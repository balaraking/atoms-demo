import PptxGenJS from "pptxgenjs";

import { readProjectFile } from "../api";
import {
  SLIDE_DESIGN_HEIGHT,
  SLIDE_DESIGN_WIDTH,
  alphaToTransparency,
  extractStylesheetPaths,
  isBackgroundClipText,
  isBoldFontWeight,
  mapTextAlign,
  parseBoxShadow,
  parseCssColor,
  parseLinearGradient,
  parseRadialGradient,
  pickGradientTextColor,
  pxToInX,
  pxToInY,
  pxToPt,
  sanitizeDeckHtml,
  sanitizePptxFilename,
  shouldEncodeBackgroundAsJpeg,
  splitCssTopLevel,
  type ParsedColor,
} from "./pptxLayout";

export interface ExportPptxResult {
  slideCount: number;
  fileName: string;
}

export interface DeckSource {
  html: string;
  css: string;
  fileName: string;
  /** Optional 1-indexed speaker notes keyed by slide number */
  speakerNotes?: Record<number, string>;
}

function rgbaCss(hex: string, alpha: number): string {
  const r = parseInt(hex.slice(0, 2), 16);
  const g = parseInt(hex.slice(2, 4), 16);
  const b = parseInt(hex.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function paintStyleBackground(
    ctx: CanvasRenderingContext2D,
    style: CSSStyleDeclaration,
    cw: number,
    ch: number,
): boolean {
  const bgColor = parseCssColor(style.backgroundColor);
  const bgImage = style.backgroundImage && style.backgroundImage !== "none" ? style.backgroundImage : "";
  const hasVisibleColor = bgColor !== null && bgColor.alpha > 0.01;
  let painted = false;

  if (hasVisibleColor && bgColor) {
    ctx.fillStyle = rgbaCss(bgColor.hex, bgColor.alpha);
    ctx.fillRect(0, 0, cw, ch);
    painted = true;
  }

  if (bgImage) {
    // CSS paints multiple background layers front-to-back, so reverse for canvas painting.
    const layers = splitCssTopLevel(bgImage).reverse();
    for (const layer of layers) {
      const lin = parseLinearGradient(layer);
      if (lin) {
        const rad = ((lin.angleDeg - 90) * Math.PI) / 180;
        const dx = Math.cos(rad);
        const dy = Math.sin(rad);
        const len = Math.abs(cw * dx) + Math.abs(ch * dy);
        const x0 = cw / 2 - (dx * len) / 2;
        const y0 = ch / 2 - (dy * len) / 2;
        const x1 = cw / 2 + (dx * len) / 2;
        const y1 = ch / 2 + (dy * len) / 2;
        const g = ctx.createLinearGradient(x0, y0, x1, y1);
        for (const stop of lin.stops) {
          g.addColorStop(stop.pos ?? 0, rgbaCss(stop.hex, stop.alpha));
        }
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, cw, ch);
        painted = true;
        continue;
      }
      const radGrad = parseRadialGradient(layer);
      if (radGrad) {
        const cx = radGrad.cx * cw;
        const cy = radGrad.cy * ch;
        const r = Math.hypot(Math.max(cx, cw - cx), Math.max(cy, ch - cy));
        const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
        for (const stop of radGrad.stops) {
          g.addColorStop(stop.pos ?? 0, rgbaCss(stop.hex, stop.alpha));
        }
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, cw, ch);
        painted = true;
      }
    }
  }
  return painted;
}

/** Paint CSS background-color + linear/radial gradient layers onto a 2D canvas. */
function renderBackgroundToDataUrl(
    style: CSSStyleDeclaration,
    width: number,
    height: number,
    borderRadiusPx = 0,
    isFullSlide = false,
): string | null {
  const bgColor = parseCssColor(style.backgroundColor);
  const bgImage = style.backgroundImage && style.backgroundImage !== "none" ? style.backgroundImage : "";
  const hasVisibleColor = bgColor !== null && bgColor.alpha > 0.01;
  if (!hasVisibleColor && !bgImage) return null;

  const scale = width >= 800 ? 1 : 2;
  const cw = Math.max(2, Math.round(width * scale));
  const ch = Math.max(2, Math.round(height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = cw;
  canvas.height = ch;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  const useJpeg = shouldEncodeBackgroundAsJpeg({
    bgColor,
    bgImage,
    borderRadiusPx,
    isFullSlide,
  });

  if (useJpeg) {
    ctx.fillStyle = "#FFFFFF";
    ctx.fillRect(0, 0, cw, ch);
  }

  if (borderRadiusPx > 0) {
    const r = Math.min(borderRadiusPx * scale, cw / 2, ch / 2);
    ctx.beginPath();
    ctx.moveTo(r, 0);
    ctx.arcTo(cw, 0, cw, ch, r);
    ctx.arcTo(cw, ch, 0, ch, r);
    ctx.arcTo(0, ch, 0, 0, r);
    ctx.arcTo(0, 0, cw, 0, r);
    ctx.closePath();
    ctx.clip();
  }

  const painted = paintStyleBackground(ctx, style, cw, ch);
  if (!painted) return null;
  return useJpeg ? canvas.toDataURL("image/jpeg", 0.88) : canvas.toDataURL("image/png");
}

/** Composite effective slide background bottom-to-top (html -> body -> ancestors -> slide). */
function resolveSlideBackground(
    slideEl: HTMLElement,
    doc: Document,
    win: Window,
): { data?: string; path?: string; color?: string } {
  const chain: CSSStyleDeclaration[] = [];
  const seen = new Set<Element>();
  const push = (el: Element | null) => {
    if (!el || seen.has(el)) return;
    seen.add(el);
    chain.push(win.getComputedStyle(el));
  };

  push(doc.documentElement);
  push(doc.body);
  const ancestors: Element[] = [];
  let cur: Element | null = slideEl;
  while (cur && cur !== doc.body && cur !== doc.documentElement) {
    ancestors.push(cur);
    cur = cur.parentElement;
  }
  for (let i = ancestors.length - 1; i >= 0; i--) {
    push(ancestors[i]);
  }

  const hasAnyImage = chain.some((st) => st.backgroundImage && st.backgroundImage !== "none");
  const visibleColors = chain
      .map((st) => parseCssColor(st.backgroundColor))
      .filter((c): c is ParsedColor => c !== null && c.alpha > 0.01);

  if (!hasAnyImage) {
    const topOpaque = [...visibleColors].reverse().find((c) => c.alpha >= 0.99);
    const fallback = topOpaque ?? visibleColors[visibleColors.length - 1];
    return { color: fallback ? fallback.hex : "FFFFFF" };
  }

  const cw = SLIDE_DESIGN_WIDTH;
  const ch = SLIDE_DESIGN_HEIGHT;
  const canvas = document.createElement("canvas");
  canvas.width = cw;
  canvas.height = ch;
  const ctx = canvas.getContext("2d");
  if (!ctx) return { color: "FFFFFF" };

  // Start from white only beneath all real document/body/slide layers
  ctx.fillStyle = "#FFFFFF";
  ctx.fillRect(0, 0, cw, ch);

  let painted = false;
  for (const st of chain) {
    if (paintStyleBackground(ctx, st, cw, ch)) painted = true;
  }
  if (!painted) return { color: "FFFFFF" };
  // Pass path hint so pptxgenjs writes .jpeg matching the image/jpeg payload instead of .png
  return { data: canvas.toDataURL("image/jpeg", 0.88), path: "slide-bg.jpeg" };
}

function serializeSvgToDataUrl(svg: SVGSVGElement, w: number, h: number, win: Window): Promise<string | null> {
  return new Promise((resolve) => {
    try {
      const clone = svg.cloneNode(true) as SVGSVGElement;
      const computed = win.getComputedStyle(svg);
      if (!clone.getAttribute("xmlns")) {
        clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
      }
      clone.setAttribute("width", String(Math.max(1, Math.round(w))));
      clone.setAttribute("height", String(Math.max(1, Math.round(h))));
      if (!clone.getAttribute("style") && computed.color) {
        clone.setAttribute("style", `color:${computed.color}`);
      }
      const xml = new XMLSerializer().serializeToString(clone);
      const blob = new Blob([xml], { type: "image/svg+xml;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const img = new Image();
      const scale = 2;
      img.onload = () => {
        try {
          const canvas = document.createElement("canvas");
          canvas.width = Math.max(2, Math.round(w * scale));
          canvas.height = Math.max(2, Math.round(h * scale));
          const ctx = canvas.getContext("2d");
          if (!ctx) {
            resolve(null);
          } else {
            ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
            resolve(canvas.toDataURL("image/png"));
          }
        } catch {
          resolve(null);
        } finally {
          URL.revokeObjectURL(url);
        }
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        resolve(null);
      };
      img.src = url;
    } catch {
      resolve(null);
    }
  });
}

function normalizePptxFont(rawFontFamily: string): string {
  const lowered = rawFontFamily.toLowerCase();
  if (lowered.includes("jetbrains") || lowered.includes("monospace") || lowered.includes("courier")) {
    return "Consolas";
  }
  if (lowered.includes("song") || lowered.includes("serif") || lowered.includes("ming")) {
    return "SimSun";
  }
  return "Microsoft YaHei";
}

function isHidden(el: Element, win: Window): boolean {
  const st = win.getComputedStyle(el);
  if (st.display === "none" || st.visibility === "hidden") return true;
  const opacity = Number(st.opacity);
  if (Number.isFinite(opacity) && opacity <= 0.01) return true;
  return false;
}

function effectiveOpacity(el: Element, root: Element, win: Window): number {
  let acc = 1;
  let cur: Element | null = el;
  while (cur && cur !== root.parentElement) {
    const o = Number(win.getComputedStyle(cur).opacity);
    if (Number.isFinite(o)) acc *= o;
    cur = cur.parentElement;
  }
  return Math.min(1, Math.max(0, acc));
}

function collectBorderSides(st: CSSStyleDeclaration): {
  top: { width: number; color: ParsedColor | null };
  right: { width: number; color: ParsedColor | null };
  bottom: { width: number; color: ParsedColor | null };
  left: { width: number; color: ParsedColor | null };
} {
  const side = (wRaw: string, styleRaw: string, cRaw: string) => {
    const width = styleRaw === "none" || styleRaw === "hidden" ? 0 : parseFloat(wRaw) || 0;
    const color = width > 0 ? parseCssColor(cRaw) : null;
    return { width: color && color.alpha > 0.01 ? width : 0, color };
  };
  return {
    top: side(st.borderTopWidth, st.borderTopStyle, st.borderTopColor),
    right: side(st.borderRightWidth, st.borderRightStyle, st.borderRightColor),
    bottom: side(st.borderBottomWidth, st.borderBottomStyle, st.borderBottomColor),
    left: side(st.borderLeftWidth, st.borderLeftStyle, st.borderLeftColor),
  };
}

function hasBlockChild(el: Element, win: Window): boolean {
  for (const child of Array.from(el.children)) {
    if (child.tagName.toLowerCase() === "svg") return true;
    const disp = win.getComputedStyle(child).display;
    if (disp === "block" || disp === "flex" || disp === "grid" || disp === "table" || disp === "list-item") {
      return true;
    }
    if (hasBlockChild(child, win)) return true;
  }
  return false;
}

function elementHasVisibleBox(st: CSSStyleDeclaration): boolean {
  const isClipText = isBackgroundClipText(st);
  if (!isClipText) {
    const bg = parseCssColor(st.backgroundColor);
    if (bg && bg.alpha > 0.01) return true;
    if (st.backgroundImage && st.backgroundImage !== "none") return true;
  }
  const b = collectBorderSides(st);
  return b.top.width > 0 || b.right.width > 0 || b.bottom.width > 0 || b.left.width > 0;
}

/** Resolve text fill color, falling back to gradient stops for background-clip:text titles. */
function resolveTextColor(el: Element, slideRoot: Element, win: Window): ParsedColor {
  const st = win.getComputedStyle(el);
  const fillRaw = (st as CSSStyleDeclaration & { webkitTextFillColor?: string }).webkitTextFillColor;
  const fillParsed = parseCssColor(fillRaw);
  const colorParsed = parseCssColor(st.color);
  const effective = fillParsed ?? colorParsed;

  if (effective && effective.alpha > 0.1) {
    return effective;
  }

  // Walk up to find a background-clip:text gradient on this element or an ancestor
  let cur: Element | null = el;
  while (cur && cur !== slideRoot.parentElement) {
    const cst = win.getComputedStyle(cur);
    if (isBackgroundClipText(cst) && cst.backgroundImage && cst.backgroundImage !== "none") {
      const gradColor = pickGradientTextColor(cst.backgroundImage);
      if (gradColor) return gradColor;
    }
    cur = cur.parentElement;
  }

  return colorParsed ?? { hex: "171717", alpha: 1 };
}

interface TextRunInput {
  text: string;
  options: PptxGenJS.TextPropsOptions;
}

function collectInlineRuns(node: Node, slideRoot: Element, win: Window, out: TextRunInput[]) {
  if (node.nodeType === Node.TEXT_NODE) {
    const text = (node.textContent || "").replace(/\s+/g, " ");
    if (!text) return;
    const parent = node.parentElement;
    if (!parent || isHidden(parent, win)) return;
    const st = win.getComputedStyle(parent);
    const color = resolveTextColor(parent, slideRoot, win);
    const op = effectiveOpacity(parent, slideRoot, win);
    const alpha = color.alpha * op;
    out.push({
      text,
      options: {
        fontSize: pxToPt(parseFloat(st.fontSize) || 16),
        fontFace: normalizePptxFont(st.fontFamily),
        bold: isBoldFontWeight(st.fontWeight),
        italic: st.fontStyle === "italic",
        color: color.hex,
        transparency: alpha < 0.99 ? alphaToTransparency(alpha) : undefined,
        underline: st.textDecorationLine.includes("underline") ? { style: "sng" } : undefined,
        strike: st.textDecorationLine.includes("line-through") ? "sngStrike" : undefined,
      },
    });
    return;
  }

  if (node.nodeType === Node.ELEMENT_NODE) {
    const el = node as Element;
    if (isHidden(el, win)) return;
    if (el.tagName === "BR") {
      out.push({ text: "", options: { breakLine: true } });
      return;
    }
    for (const child of Array.from(el.childNodes)) {
      collectInlineRuns(child, slideRoot, win, out);
    }
  }
}

function trimRuns(runs: TextRunInput[]): TextRunInput[] {
  const copy = runs.map((r) => ({ ...r }));
  while (copy.length > 0 && !copy[0].options.breakLine) {
    const t = copy[0].text.replace(/^\s+/, "");
    if (!t) {
      copy.shift();
    } else {
      copy[0].text = t;
      break;
    }
  }
  while (copy.length > 0 && !copy[copy.length - 1].options.breakLine) {
    const t = copy[copy.length - 1].text.replace(/\s+$/, "");
    if (!t) {
      copy.pop();
    } else {
      copy[copy.length - 1].text = t;
      break;
    }
  }
  return copy;
}

function clampRect(rect: DOMRect, slideRect: DOMRect) {
  const x = rect.left - slideRect.left;
  const y = rect.top - slideRect.top;
  const w = rect.width;
  const h = rect.height;
  return { x, y, w, h };
}

function isInsideSlide(r: { x: number; y: number; w: number; h: number }): boolean {
  if (r.w <= 0.5 || r.h <= 0.5) return false;
  if (r.x >= SLIDE_DESIGN_WIDTH || r.y >= SLIDE_DESIGN_HEIGHT) return false;
  if (r.x + r.w <= 0 || r.y + r.h <= 0) return false;
  return true;
}

function buildPptxShadow(
    rawShadow: string | null | undefined,
    opacityScale: number,
): PptxGenJS.ShadowProps | undefined {
  const parsed = parseBoxShadow(rawShadow);
  if (!parsed) return undefined;
  const distPx = Math.hypot(parsed.offsetX, parsed.offsetY);
  const angleRad = Math.atan2(parsed.offsetY, parsed.offsetX);
  const angleDeg = ((angleRad * 180) / Math.PI + 360) % 360;
  return {
    type: "outer",
    color: parsed.color.hex,
    opacity: Math.min(1, Math.max(0.05, parsed.color.alpha * opacityScale)),
    blur: Math.max(1, Math.round(pxToPt(parsed.blur))),
    offset: Math.max(0, Math.round(pxToPt(distPx))),
    angle: Math.round(angleDeg),
  };
}

function renderPseudoElement(
    pptx: PptxGenJS,
    slide: PptxGenJS.Slide,
    el: Element,
    pseudo: "::before" | "::after",
    parentBox: { x: number; y: number; w: number; h: number },
    slideEl: Element,
    win: Window,
) {
  const pst = win.getComputedStyle(el, pseudo);
  if (!pst || pst.content === "none" || pst.content === "normal" || pst.display === "none" || pst.visibility === "hidden") {
    return;
  }
  const op = effectiveOpacity(el, slideEl, win) * (Number.isFinite(Number(pst.opacity)) ? Number(pst.opacity) : 1);
  if (op <= 0.02) return;

  const w = parseFloat(pst.width) || 0;
  const h = parseFloat(pst.height) || 0;
  const rawContent = pst.content.replace(/^["']|["']$/g, "");
  const isAbs = pst.position === "absolute" || pst.position === "fixed";
  const topPx = parseFloat(pst.top);
  const leftPx = parseFloat(pst.left);
  const rightPx = parseFloat(pst.right);
  const bottomPx = parseFloat(pst.bottom);

  const pw = w > 0 ? w : Math.max(10, rawContent.length * (parseFloat(pst.fontSize) || 12) * 0.9);
  const ph = h > 0 ? h : Math.max(10, parseFloat(pst.fontSize) || 12);

  let px = parentBox.x;
  let py = parentBox.y;
  if (isAbs) {
    if (Number.isFinite(leftPx)) px = parentBox.x + leftPx;
    else if (Number.isFinite(rightPx)) px = parentBox.x + parentBox.w - pw - rightPx;
    if (Number.isFinite(topPx)) py = parentBox.y + topPx;
    else if (Number.isFinite(bottomPx)) py = parentBox.y + parentBox.h - ph - bottomPx;
  }

  const pBox = { x: px, y: py, w: pw, h: ph };
  if (!isInsideSlide(pBox)) return;

  const radiusPx = parseFloat(pst.borderTopLeftRadius) || 0;
  if (elementHasVisibleBox(pst) && w > 0 && h > 0) {
    const bgImg = pst.backgroundImage && pst.backgroundImage !== "none" ? pst.backgroundImage : "";
    if (bgImg) {
      const dataUrl = renderBackgroundToDataUrl(pst, pw, ph, radiusPx, false);
      if (dataUrl) {
        slide.addImage({
          data: dataUrl,
          x: pxToInX(px),
          y: pxToInY(py),
          w: pxToInX(pw),
          h: pxToInY(ph),
        });
      }
    } else {
      const bg = parseCssColor(pst.backgroundColor);
      if (bg && bg.alpha * op > 0.01) {
        const isCircle = radiusPx >= Math.min(pw, ph) * 0.45;
        slide.addShape(
            isCircle ? pptx.ShapeType.ellipse : radiusPx >= 2 ? pptx.ShapeType.roundRect : pptx.ShapeType.rect,
            {
              x: pxToInX(px),
              y: pxToInY(py),
              w: pxToInX(pw),
              h: pxToInY(ph),
              fill: {
                color: bg.hex,
                transparency: bg.alpha * op < 0.99 ? alphaToTransparency(bg.alpha * op) : undefined,
              },
              line: { type: "none" },
              shadow: buildPptxShadow(pst.boxShadow, op),
            },
        );
      }
    }
  }

  // Render decorative pseudo-element glyphs (e.g., CSS snowflakes "❄", bullets, icons)
  const text = rawContent.trim();
  if (text && text !== " ") {
    const color = parseCssColor(pst.color) ?? { hex: "FFFFFF", alpha: 1 };
    slide.addText(text, {
      x: pxToInX(px),
      y: pxToInY(py),
      w: pxToInX(Math.max(10, pw)),
      h: pxToInY(Math.max(10, ph)),
      fontSize: pxToPt(parseFloat(pst.fontSize) || 14),
      fontFace: normalizePptxFont(pst.fontFamily),
      color: color.hex,
      transparency: color.alpha * op < 0.99 ? alphaToTransparency(color.alpha * op) : undefined,
      align: "center",
      valign: "middle",
      margin: 0,
    });
  }
}

async function renderSlideToPptx(
    pptx: PptxGenJS,
    slideEl: HTMLElement,
    win: Window,
    doc: Document,
    note?: string,
) {
  const slide = pptx.addSlide();
  if (note && note.trim()) {
    slide.addNotes(note.trim());
  }
  const slideRect = slideEl.getBoundingClientRect();

  // 1) Composite slide background (html -> body -> ancestors -> slide) so dark deck themes survive export
  slide.background = resolveSlideBackground(slideEl, doc, win);

  renderPseudoElement(pptx, slide, slideEl, "::before", { x: 0, y: 0, w: SLIDE_DESIGN_WIDTH, h: SLIDE_DESIGN_HEIGHT }, slideEl, win);

  const handledTextParents = new WeakSet<Node>();

  // 2) Walk DOM tree in paint order
  async function walk(el: Element) {
    if (el !== slideEl && isHidden(el, win)) return;

    const tag = el.tagName.toLowerCase();
    const rect = el.getBoundingClientRect();
    const box = clampRect(rect, slideRect);
    const st = win.getComputedStyle(el);

    if (el !== slideEl) {
      if (tag === "svg") {
        if (isInsideSlide(box)) {
          const dataUrl = await serializeSvgToDataUrl(el as unknown as SVGSVGElement, box.w, box.h, win);
          if (dataUrl) {
            slide.addImage({
              data: dataUrl,
              x: pxToInX(box.x),
              y: pxToInY(box.y),
              w: pxToInX(box.w),
              h: pxToInY(box.h),
            });
          }
        }
        return;
      }

      if (isInsideSlide(box) && elementHasVisibleBox(st)) {
        const opacity = effectiveOpacity(el, slideEl, win);
        const bg = parseCssColor(st.backgroundColor);
        const radiusPx = parseFloat(st.borderTopLeftRadius) || 0;
        const borders = collectBorderSides(st);
        const hasUniformBorder =
            borders.top.width > 0 &&
            borders.top.width === borders.right.width &&
            borders.top.width === borders.bottom.width &&
            borders.top.width === borders.left.width &&
            borders.top.color?.hex === borders.bottom.color?.hex;

        const isClipText = isBackgroundClipText(st);
        if (!isClipText && st.backgroundImage && st.backgroundImage !== "none") {
          const img = renderBackgroundToDataUrl(st, box.w, box.h, radiusPx, false);
          if (img) {
            slide.addImage({
              data: img,
              x: pxToInX(box.x),
              y: pxToInY(box.y),
              w: pxToInX(box.w),
              h: pxToInY(box.h),
            });
          }
        } else if (!isClipText && bg && bg.alpha * opacity > 0.01) {
          const fillAlpha = bg.alpha * opacity;
          const borderColor = hasUniformBorder ? borders.top.color : null;
          const rectRadius =
              radiusPx > 0 ? Math.min(1, radiusPx / Math.max(1, Math.min(box.w, box.h))) : 0;
          slide.addShape(radiusPx >= 2 ? pptx.ShapeType.roundRect : pptx.ShapeType.rect, {
            x: pxToInX(box.x),
            y: pxToInY(box.y),
            w: pxToInX(box.w),
            h: pxToInY(box.h),
            rectRadius: radiusPx >= 2 ? rectRadius : undefined,
            fill: {
              color: bg.hex,
              transparency: fillAlpha < 0.99 ? alphaToTransparency(fillAlpha) : undefined,
            },
            line:
                borderColor && borders.top.width > 0
                    ? {
                      color: borderColor.hex,
                      width: pxToPt(borders.top.width),
                      transparency:
                          borderColor.alpha * opacity < 0.99
                              ? alphaToTransparency(borderColor.alpha * opacity)
                              : undefined,
                    }
                    : { type: "none" },
            shadow: buildPptxShadow(st.boxShadow, opacity),
          });
        } else if (hasUniformBorder && borders.top.color) {
          const bc = borders.top.color;
          const rectRadius =
              radiusPx > 0 ? Math.min(1, radiusPx / Math.max(1, Math.min(box.w, box.h))) : 0;
          slide.addShape(radiusPx >= 2 ? pptx.ShapeType.roundRect : pptx.ShapeType.rect, {
            x: pxToInX(box.x),
            y: pxToInY(box.y),
            w: pxToInX(box.w),
            h: pxToInY(box.h),
            rectRadius: radiusPx >= 2 ? rectRadius : undefined,
            fill: { type: "none" },
            line: {
              color: bc.hex,
              width: pxToPt(borders.top.width),
              transparency:
                  bc.alpha * opacity < 0.99 ? alphaToTransparency(bc.alpha * opacity) : undefined,
            },
          });
        }

        // Non-uniform side borders (e.g. colored top accent bar or dashed footer divider)
        if (!hasUniformBorder) {
          if (borders.top.width > 0 && borders.top.color) {
            slide.addShape(pptx.ShapeType.rect, {
              x: pxToInX(box.x),
              y: pxToInY(box.y),
              w: pxToInX(box.w),
              h: pxToInY(Math.max(1, borders.top.width)),
              fill: {
                color: borders.top.color.hex,
                transparency: alphaToTransparency(borders.top.color.alpha * opacity),
              },
              line: { type: "none" },
            });
          }
          if (borders.bottom.width > 0 && borders.bottom.color) {
            slide.addShape(pptx.ShapeType.rect, {
              x: pxToInX(box.x),
              y: pxToInY(box.y + box.h - borders.bottom.width),
              w: pxToInX(box.w),
              h: pxToInY(Math.max(1, borders.bottom.width)),
              fill: {
                color: borders.bottom.color.hex,
                transparency: alphaToTransparency(borders.bottom.color.alpha * opacity),
              },
              line: { type: "none" },
            });
          }
          if (borders.left.width > 0 && borders.left.color) {
            slide.addShape(pptx.ShapeType.rect, {
              x: pxToInX(box.x),
              y: pxToInY(box.y),
              w: pxToInX(Math.max(1, borders.left.width)),
              h: pxToInY(box.h),
              fill: {
                color: borders.left.color.hex,
                transparency: alphaToTransparency(borders.left.color.alpha * opacity),
              },
              line: { type: "none" },
            });
          }
          if (borders.right.width > 0 && borders.right.color) {
            slide.addShape(pptx.ShapeType.rect, {
              x: pxToInX(box.x + box.w - borders.right.width),
              y: pxToInY(box.y),
              w: pxToInX(Math.max(1, borders.right.width)),
              h: pxToInY(box.h),
              fill: {
                color: borders.right.color.hex,
                transparency: alphaToTransparency(borders.right.color.alpha * opacity),
              },
              line: { type: "none" },
            });
          }
        }
      }

      // Decorative ::before pseudo-element (e.g. colored string lights, accent dots)
      renderPseudoElement(pptx, slide, el, "::before", box, slideEl, win);

      // Leaf text block: emit one editable rich-text box preserving inline spans!
      const rawText = (el.textContent || "").trim();
      if (rawText && !hasBlockChild(el, win) && isInsideSlide(box)) {
        const runs: TextRunInput[] = [];
        for (const child of Array.from(el.childNodes)) {
          collectInlineRuns(child, slideEl, win, runs);
        }
        const trimmed = trimRuns(runs);
        if (trimmed.length > 0) {
          const padL = parseFloat(st.paddingLeft) || 0;
          const padR = parseFloat(st.paddingRight) || 0;
          const padT = parseFloat(st.paddingTop) || 0;
          const padB = parseFloat(st.paddingBottom) || 0;
          const tx = box.x + padL;
          const ty = box.y + padT;
          const tw = Math.max(8, box.w - padL - padR);
          const th = Math.max(8, box.h - padT - padB);
          const fontSize = parseFloat(st.fontSize) || 16;
          const lineHeight = parseFloat(st.lineHeight);
          const lineSpacingMultiple =
              Number.isFinite(lineHeight) && fontSize > 0
                  ? Math.min(2.2, Math.max(1.0, lineHeight / fontSize))
                  : undefined;

          slide.addText(
              trimmed.map((r) => ({ text: r.text, options: r.options })),
              {
                x: pxToInX(tx),
                y: pxToInY(ty),
                w: pxToInX(tw),
                h: pxToInY(th),
                align: mapTextAlign(st.textAlign),
                valign: st.display.includes("flex") && st.alignItems === "center" ? "middle" : "top",
                margin: 0,
                wrap: true,
                lineSpacingMultiple,
              },
          );
          handledTextParents.add(el);
          return;
        }
      }
    }

    // Handle direct text nodes sitting alongside block children
    for (const child of Array.from(el.childNodes)) {
      if (child.nodeType === Node.TEXT_NODE && !handledTextParents.has(el)) {
        const text = (child.textContent || "").replace(/\s+/g, " ").trim();
        if (!text) continue;
        const range = doc.createRange();
        range.selectNodeContents(child);
        const tr = range.getBoundingClientRect();
        const tBox = clampRect(tr, slideRect);
        if (!isInsideSlide(tBox)) continue;
        const color = resolveTextColor(el, slideEl, win);
        const op = effectiveOpacity(el, slideEl, win);
        slide.addText(text, {
          x: pxToInX(tBox.x),
          y: pxToInY(tBox.y),
          w: pxToInX(Math.max(12, tBox.w + 4)),
          h: pxToInY(Math.max(12, tBox.h + 2)),
          fontSize: pxToPt(parseFloat(st.fontSize) || 16),
          fontFace: normalizePptxFont(st.fontFamily),
          bold: isBoldFontWeight(st.fontWeight),
          italic: st.fontStyle === "italic",
          color: color.hex,
          transparency: color.alpha * op < 0.99 ? alphaToTransparency(color.alpha * op) : undefined,
          align: mapTextAlign(st.textAlign),
          margin: 0,
          wrap: true,
        });
      } else if (child.nodeType === Node.ELEMENT_NODE) {
        await walk(child as Element);
      }
    }

    if (el !== slideEl) {
      renderPseudoElement(pptx, slide, el, "::after", box, slideEl, win);
    }
  }

  await walk(slideEl);
  renderPseudoElement(pptx, slide, slideEl, "::after", { x: 0, y: 0, w: SLIDE_DESIGN_WIDTH, h: SLIDE_DESIGN_HEIGHT }, slideEl, win);
}

/** Build a .pptx file from a sanitized HTML/CSS deck inside a no-script sandboxed iframe. */
export async function exportDeckToPptx(source: DeckSource): Promise<ExportPptxResult> {
  const safeHtml = sanitizeDeckHtml(source.html, source.css);
  const iframe = document.createElement("iframe");
  // Strictly NO allow-scripts: untrusted slide HTML can never execute JavaScript during export.
  iframe.setAttribute("sandbox", "allow-same-origin");
  iframe.setAttribute("aria-hidden", "true");
  iframe.style.position = "fixed";
  iframe.style.left = "-10000px";
  iframe.style.top = "0";
  iframe.style.width = `${SLIDE_DESIGN_WIDTH}px`;
  iframe.style.height = `${SLIDE_DESIGN_HEIGHT}px`;
  iframe.style.border = "0";
  iframe.style.visibility = "hidden";
  iframe.style.pointerEvents = "none";

  try {
    const loaded = new Promise<void>((resolve, reject) => {
      const timer = window.setTimeout(() => reject(new Error("渲染超时")), 8000);
      iframe.addEventListener(
          "load",
          () => {
            window.clearTimeout(timer);
            resolve();
          },
          { once: true },
      );
      iframe.addEventListener(
          "error",
          () => {
            window.clearTimeout(timer);
            reject(new Error("幻灯片加载失败"));
          },
          { once: true },
      );
    });
    iframe.srcdoc = safeHtml;
    document.body.appendChild(iframe);
    await loaded;

    const doc = iframe.contentDocument;
    const win = iframe.contentWindow;
    if (!doc || !win) throw new Error("无法读取幻灯片文档");

    if (doc.fonts?.ready) {
      await Promise.race([doc.fonts.ready, new Promise((r) => setTimeout(r, 1200))]);
    }

    const slideNodes = Array.from(doc.body.children).filter(
        (el): el is HTMLElement => el.tagName === "SECTION" && el.classList.contains("slide"),
    );
    const targets: HTMLElement[] = slideNodes.length > 0 ? slideNodes : [doc.body];

    const pptx = new PptxGenJS();
    pptx.layout = "LAYOUT_WIDE";
    pptx.author = "Atoms";
    pptx.title = source.fileName.replace(/\.pptx$/i, "");

    for (let idx = 0; idx < targets.length; idx++) {
      const el = targets[idx];
      for (const s of targets) {
        s.classList.toggle("atoms-export-hidden", s !== el);
      }
      // Force layout before measuring rects
      void el.getBoundingClientRect();
      await renderSlideToPptx(pptx, el, win, doc, source.speakerNotes?.[idx + 1]);
    }

    await pptx.writeFile({ fileName: source.fileName });
    return { slideCount: targets.length, fileName: source.fileName };
  } finally {
    iframe.remove();
  }
}

/** Load workspace index.html + referenced local CSS files and export as a real .pptx file. */
export async function exportProjectSlidesToPptx(
    pid: string,
    projectName: string | undefined,
    files: readonly string[],
    speakerNotes?: Record<number, string>,
): Promise<ExportPptxResult> {
  const indexRes = await readProjectFile(pid, "index.html");
  const html = indexRes.content;
  const linked = extractStylesheetPaths(html);
  const availableSet = new Set(files);
  const cssToLoad = linked.filter((p) => availableSet.size === 0 || availableSet.has(p));

  const cssChunks: string[] = [];
  for (const cssPath of cssToLoad) {
    try {
      const res = await readProjectFile(pid, cssPath);
      cssChunks.push(res.content);
    } catch {
      /* Missing optional stylesheet: skip gracefully */
    }
  }

  return exportDeckToPptx({
    html,
    css: cssChunks.join("\n"),
    fileName: sanitizePptxFilename(projectName, pid),
    speakerNotes,
  });
}
