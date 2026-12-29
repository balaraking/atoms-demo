import PptxGenJS from "pptxgenjs";

import { readProjectFile } from "../api";
import { normalizeWorkspacePath } from "../stores/agui";
import {
  PPTX_HEIGHT_IN,
  PPTX_WIDTH_IN,
  SLIDE_DESIGN_HEIGHT,
  SLIDE_DESIGN_WIDTH,
  alphaToTransparency,
  borderPxToPt,
  buildForeignObjectSvgDataUrl,
  computeEditableTextBox,
  extractCssImportPaths,
  extractStylesheetPaths,
  isBackgroundClipText,
  isBoldFontWeight,
  mapTextAlign,
  parseBackgroundSizeTile,
  parseBoxShadow,
  parseCssColor,
  parseLinearGradient,
  parseRadialGradient,
  parseSpeechMarkdown,
  pickGradientTextColor,
  pxToInX,
  pxToInY,
  pxToPt,
  sanitizeDeckHtml,
  sanitizePptxFilename,
  shouldEncodeBackgroundAsJpeg,
  splitCssTopLevel,
  stripExternalCssUrls,
  type GradientStop,
  type ParsedColor,
} from "./pptxLayout";

export type PptxExportMode = "hybrid" | "image";

export interface ExportPptxResult {
  slideCount: number;
  fileName: string;
  mode: PptxExportMode;
}

export interface DeckSource {
  html: string;
  css: string;
  fileName: string;
  /** Optional 1-indexed speaker notes keyed by slide number */
  speakerNotes?: Record<number, string>;
  /** "hybrid" (default): 2x high-fidelity backdrop (all visuals except HTML text) + native editable PPTX textboxes.
   *  "image": 2x pixel-exact full-slide raster (including gradient fonts/webfonts, non-editable). */
  mode?: PptxExportMode;
}

function rgbaCss(hex: string, alpha: number): string {
  const r = parseInt(hex.slice(0, 2), 16);
  const g = parseInt(hex.slice(2, 4), 16);
  const b = parseInt(hex.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

const cssColorCache = new Map<string, ParsedColor | null>();
let colorProbeCtx: CanvasRenderingContext2D | null | undefined;

function getColorProbeCtx(): CanvasRenderingContext2D | null {
  if (colorProbeCtx !== undefined) return colorProbeCtx;
  if (typeof document === "undefined") {
    colorProbeCtx = null;
    return null;
  }
  const canvas = document.createElement("canvas");
  canvas.width = 1;
  canvas.height = 1;
  colorProbeCtx = canvas.getContext("2d", { willReadFrequently: true });
  return colorProbeCtx;
}

/** Resolve any browser-supported CSS color (including oklch/oklab/lab/lch/color-mix/named colors). */
function resolveCssColor(raw: string | null | undefined): ParsedColor | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();
  if (lower === "transparent" || lower === "none") return null;

  const fast = parseCssColor(trimmed);
  if (fast) return fast;

  if (cssColorCache.has(lower)) return cssColorCache.get(lower) ?? null;

  const ctx = getColorProbeCtx();
  if (!ctx) return null;
  try {
    if (typeof CSS !== "undefined" && typeof CSS.supports === "function" && !CSS.supports("color", trimmed)) {
      cssColorCache.set(lower, null);
      return null;
    }
    ctx.clearRect(0, 0, 1, 1);
    ctx.fillStyle = "#000000";
    ctx.fillStyle = trimmed;
    ctx.fillRect(0, 0, 1, 1);
    const data = ctx.getImageData(0, 0, 1, 1).data;
    const toHex = (n: number) => n.toString(16).toUpperCase().padStart(2, "0");
    const parsed: ParsedColor = {
      hex: `${toHex(data[0])}${toHex(data[1])}${toHex(data[2])}`,
      alpha: Math.min(1, Math.max(0, data[3] / 255)),
    };
    if (cssColorCache.size > 512) cssColorCache.clear();
    cssColorCache.set(lower, parsed);
    return parsed;
  } catch {
    cssColorCache.set(lower, null);
    return null;
  }
}

function resolveStopOffset(stop: GradientStop, index: number, total: number, spanPx: number): number {
  if (typeof stop.posPx === "number" && Number.isFinite(stop.posPx)) {
    return Math.min(1, Math.max(0, stop.posPx / Math.max(1, spanPx)));
  }
  if (typeof stop.pos === "number" && Number.isFinite(stop.pos)) {
    return Math.min(1, Math.max(0, stop.pos));
  }
  return total <= 1 ? 0 : index / (total - 1);
}

function parseBgPositionOffset(raw: string | undefined, containerW: number, containerH: number, itemW: number, itemH: number): { x: number; y: number } {
  if (!raw) return { x: 0, y: 0 };
  const tokens = raw.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const resolveAxis = (tok: string | undefined, container: number, item: number): number => {
    if (!tok || tok === "left" || tok === "top") return 0;
    if (tok === "right" || tok === "bottom") return container - item;
    if (tok === "center") return (container - item) / 2;
    if (tok.endsWith("%")) {
      const pct = Number(tok.slice(0, -1));
      return Number.isFinite(pct) ? ((container - item) * pct) / 100 : 0;
    }
    if (tok.endsWith("px")) {
      const px = Number(tok.slice(0, -2));
      return Number.isFinite(px) ? px : 0;
    }
    return 0;
  };
  return {
    x: resolveAxis(tokens[0], containerW, itemW),
    y: resolveAxis(tokens[1] ?? (tokens[0] === "center" ? "center" : "0px"), containerH, itemH),
  };
}

function paintGradientToRect(
  ctx: CanvasRenderingContext2D,
  layer: string,
  w: number,
  h: number,
): boolean {
  const lin = parseLinearGradient(layer, resolveCssColor);
  if (lin) {
    const rad = ((lin.angleDeg - 90) * Math.PI) / 180;
    const dx = Math.cos(rad);
    const dy = Math.sin(rad);
    const len = Math.max(1, Math.abs(w * dx) + Math.abs(h * dy));
    const x0 = w / 2 - (dx * len) / 2;
    const y0 = h / 2 - (dy * len) / 2;
    const x1 = w / 2 + (dx * len) / 2;
    const y1 = h / 2 + (dy * len) / 2;
    const g = ctx.createLinearGradient(x0, y0, x1, y1);
    for (let i = 0; i < lin.stops.length; i++) {
      const stop = lin.stops[i];
      const offset = resolveStopOffset(stop, i, lin.stops.length, len);
      g.addColorStop(offset, rgbaCss(stop.hex, stop.alpha));
    }
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
    return true;
  }

  const radGrad = parseRadialGradient(layer, resolveCssColor);
  if (radGrad) {
    const cx = radGrad.cx * w;
    const cy = radGrad.cy * h;
    const hasExplicitRadii =
      typeof radGrad.rxPx === "number" &&
      radGrad.rxPx > 0 &&
      typeof radGrad.ryPx === "number" &&
      radGrad.ryPx > 0;
    if (hasExplicitRadii) {
      const rx = radGrad.rxPx!;
      const ry = radGrad.ryPx!;
      const scaleY = ry / rx;
      ctx.save();
      ctx.translate(cx, cy);
      ctx.scale(1, scaleY);
      const g = ctx.createRadialGradient(0, 0, 0, 0, 0, rx);
      for (let i = 0; i < radGrad.stops.length; i++) {
        const stop = radGrad.stops[i];
        const offset = resolveStopOffset(stop, i, radGrad.stops.length, rx);
        g.addColorStop(offset, rgbaCss(stop.hex, stop.alpha));
      }
      ctx.fillStyle = g;
      ctx.fillRect(-cx - 2, (-cy - 2) / scaleY, w + 4, (h + 4) / scaleY);
      ctx.restore();
    } else {
      const r = Math.max(1, Math.hypot(Math.max(cx, w - cx), Math.max(cy, h - cy)));
      const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
      for (let i = 0; i < radGrad.stops.length; i++) {
        const stop = radGrad.stops[i];
        const offset = resolveStopOffset(stop, i, radGrad.stops.length, r);
        g.addColorStop(offset, rgbaCss(stop.hex, stop.alpha));
      }
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);
    }
    return true;
  }

  return false;
}

function paintStyleBackground(
    ctx: CanvasRenderingContext2D,
    style: CSSStyleDeclaration,
    cw: number,
    ch: number,
    layerOpacity = 1,
): boolean {
  const bgColor = resolveCssColor(style.backgroundColor);
  const bgImage = style.backgroundImage && style.backgroundImage !== "none" ? style.backgroundImage : "";
  const hasVisibleColor = bgColor !== null && bgColor.alpha > 0.01;
  const clampedOpacity = Math.min(1, Math.max(0, Number.isFinite(layerOpacity) ? layerOpacity : 1));
  if (clampedOpacity <= 0.01) return false;
  let painted = false;

  ctx.save();
  if (clampedOpacity < 0.999) {
    ctx.globalAlpha = clampedOpacity;
  }

  if (hasVisibleColor && bgColor) {
    ctx.fillStyle = rgbaCss(bgColor.hex, bgColor.alpha);
    ctx.fillRect(0, 0, cw, ch);
    painted = true;
  }

  if (bgImage) {
    const rawLayers = splitCssTopLevel(bgImage);
    const sizeTokens = splitCssTopLevel(style.backgroundSize || "");
    const repeatTokens = splitCssTopLevel(style.backgroundRepeat || "");
    const posTokens = splitCssTopLevel(style.backgroundPosition || "");

    // CSS paints multiple background layers front-to-back, so iterate from last to first.
    for (let i = rawLayers.length - 1; i >= 0; i--) {
      const layer = rawLayers[i];
      const sizeRaw = sizeTokens.length > 0 ? sizeTokens[i % sizeTokens.length] : "";
      const repeatRaw = (repeatTokens.length > 0 ? repeatTokens[i % repeatTokens.length] : "repeat")
        .trim()
        .toLowerCase();
      const posRaw = posTokens.length > 0 ? posTokens[i % posTokens.length] : "";

      try {
        const tile = parseBackgroundSizeTile(sizeRaw, cw, ch);
        if (tile) {
          const tileCanvas = document.createElement("canvas");
          tileCanvas.width = tile.w;
          tileCanvas.height = tile.h;
          const tctx = tileCanvas.getContext("2d");
          if (!tctx || !paintGradientToRect(tctx, layer, tile.w, tile.h)) continue;

          if (repeatRaw === "no-repeat") {
            const offset = parseBgPositionOffset(posRaw, cw, ch, tile.w, tile.h);
            ctx.drawImage(tileCanvas, offset.x, offset.y);
            painted = true;
          } else {
            const repeatMode: "repeat" | "repeat-x" | "repeat-y" =
              repeatRaw === "repeat-x"
                ? "repeat-x"
                : repeatRaw === "repeat-y"
                  ? "repeat-y"
                  : "repeat";
            const pattern = ctx.createPattern(tileCanvas, repeatMode);
            if (pattern) {
              const offset = parseBgPositionOffset(posRaw, cw, ch, tile.w, tile.h);
              ctx.save();
              ctx.translate(offset.x % tile.w, offset.y % tile.h);
              ctx.fillStyle = pattern;
              ctx.fillRect(-tile.w, -tile.h, cw + tile.w * 2, ch + tile.h * 2);
              ctx.restore();
              painted = true;
            }
          }
          continue;
        }

        if (paintGradientToRect(ctx, layer, cw, ch)) {
          painted = true;
        }
      } catch {
        // Ignore a single unsupported/malformed layer so base background layers stay intact.
      }
    }
  }
  ctx.restore();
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
  const bgColor = resolveCssColor(style.backgroundColor);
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
    ctx.fillStyle = bgColor && bgColor.alpha >= 0.99 ? rgbaCss(bgColor.hex, 1) : "#FFFFFF";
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

function isFullBleedBgPseudo(pst: CSSStyleDeclaration | null, cw: number, ch: number): boolean {
  if (!pst || pst.content === "none" || pst.content === "normal") return false;
  if (pst.display === "none" || pst.visibility === "hidden") return false;
  const opacity = Number(pst.opacity);
  if (Number.isFinite(opacity) && opacity <= 0.01) return false;
  const isAbsOrFixed = pst.position === "absolute" || pst.position === "fixed";
  if (!isAbsOrFixed) return false;
  const rawContent = pst.content.replace(/^["']|["']$/g, "").trim();
  if (rawContent !== "") return false;
  const w = parseFloat(pst.width) || 0;
  const h = parseFloat(pst.height) || 0;
  if (w < cw * 0.8 || h < ch * 0.8) return false;
  const bgColor = resolveCssColor(pst.backgroundColor);
  const hasImage = Boolean(pst.backgroundImage && pst.backgroundImage !== "none");
  return hasImage || (bgColor !== null && bgColor.alpha > 0.01);
}

function sampleCanvasFallbackHex(ctx: CanvasRenderingContext2D, cw: number, ch: number): string {
  try {
    const pts: Array<[number, number]> = [
      [8, 8],
      [Math.max(0, cw - 9), 8],
      [8, Math.max(0, ch - 9)],
      [Math.max(0, cw - 9), Math.max(0, ch - 9)],
      [Math.round(cw * 0.5), 8],
      [Math.round(cw * 0.5), Math.max(0, ch - 9)],
    ];
    let r = 0;
    let g = 0;
    let b = 0;
    let count = 0;
    for (const [x, y] of pts) {
      const px = ctx.getImageData(x, y, 1, 1).data;
      if (px[3] >= 200) {
        r += px[0];
        g += px[1];
        b += px[2];
        count++;
      }
    }
    if (count > 0) {
      const toHex = (v: number) =>
        Math.min(255, Math.max(0, Math.round(v / count)))
          .toString(16)
          .toUpperCase()
          .padStart(2, "0");
      return `${toHex(r)}${toHex(g)}${toHex(b)}`;
    }
  } catch {
    /* ignore canvas readback errors */
  }
  return "FFFFFF";
}

/**
 * Composite effective slide background bottom-to-top (html -> body -> ancestors -> slide + full-bleed pseudos).
 * Returns a solid fallback hex color for `<p:bg>` plus an optional lossless PNG data URL to place as a
 * full-bleed bottom `<p:pic>` layer so WPS/PowerPoint/Keynote never drop dark gradient backgrounds.
 */
function resolveSlideBackground(
    slideEl: HTMLElement,
    doc: Document,
    win: Window,
): {
  fallbackColor: string;
  imageDataUrl: string | null;
  consumedSlidePseudos: Set<"::before" | "::after">;
} {
  const cw = SLIDE_DESIGN_WIDTH;
  const ch = SLIDE_DESIGN_HEIGHT;
  const chain: Array<{ style: CSSStyleDeclaration; opacity: number }> = [];
  const consumedSlidePseudos = new Set<"::before" | "::after">();
  const seen = new Set<Element>();

  const pushElWithPseudos = (el: Element | null, includePseudos: boolean, isSlide: boolean) => {
    if (!el || seen.has(el)) return;
    seen.add(el);
    const elStyle = win.getComputedStyle(el);
    const rawElOp = Number(elStyle.opacity);
    const elOpacity = Number.isFinite(rawElOp) ? Math.min(1, Math.max(0, rawElOp)) : 1;
    // Slide element opacity also applies to content; keep base slide bg opaque unless explicitly faded
    chain.push({ style: elStyle, opacity: isSlide ? 1 : elOpacity });
    if (includePseudos) {
      for (const pseudo of ["::before", "::after"] as const) {
        const pst = win.getComputedStyle(el, pseudo);
        if (isFullBleedBgPseudo(pst, cw, ch)) {
          const rawPOp = Number(pst.opacity);
          const pOpacity = Number.isFinite(rawPOp) ? Math.min(1, Math.max(0, rawPOp)) : 1;
          chain.push({ style: pst, opacity: pOpacity });
          if (isSlide) consumedSlidePseudos.add(pseudo);
        }
      }
    }
  };

  pushElWithPseudos(doc.documentElement, true, false);
  pushElWithPseudos(doc.body, true, false);

  const ancestors: Element[] = [];
  let cur: Element | null = slideEl;
  while (cur && cur !== doc.body && cur !== doc.documentElement) {
    ancestors.push(cur);
    cur = cur.parentElement;
  }
  for (let i = ancestors.length - 1; i >= 0; i--) {
    const isSlide = ancestors[i] === slideEl;
    pushElWithPseudos(ancestors[i], isSlide, isSlide);
  }

  const hasAnyImage = chain.some((item) => item.style.backgroundImage && item.style.backgroundImage !== "none");
  const visibleColors = chain
      .map((item) => {
        const c = resolveCssColor(item.style.backgroundColor);
        return c ? { hex: c.hex, alpha: c.alpha * item.opacity } : null;
      })
      .filter((c): c is ParsedColor => c !== null && c.alpha > 0.01);

  if (!hasAnyImage) {
    const topOpaque = [...visibleColors].reverse().find((c) => c.alpha >= 0.99);
    const fallback = topOpaque ?? visibleColors[visibleColors.length - 1];
    return {
      fallbackColor: fallback ? fallback.hex : "FFFFFF",
      imageDataUrl: null,
      consumedSlidePseudos,
    };
  }

  const canvas = document.createElement("canvas");
  canvas.width = cw;
  canvas.height = ch;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return { fallbackColor: "FFFFFF", imageDataUrl: null, consumedSlidePseudos };

  // Start from the bottom-most opaque background color if present so translucent glows never flash white
  const firstOpaque = visibleColors.find((c) => c.alpha >= 0.99);
  ctx.fillStyle = firstOpaque ? rgbaCss(firstOpaque.hex, 1) : "#FFFFFF";
  ctx.fillRect(0, 0, cw, ch);

  let painted = false;
  for (const item of chain) {
    if (paintStyleBackground(ctx, item.style, cw, ch, item.opacity)) painted = true;
  }
  if (!painted) {
    return { fallbackColor: "FFFFFF", imageDataUrl: null, consumedSlidePseudos };
  }

  // Sample actual rendered canvas color as solid <p:bg> fallback, and emit lossless PNG as bottom <p:pic>
  const fallbackColor = sampleCanvasFallbackHex(ctx, cw, ch);
  return {
    fallbackColor,
    imageDataUrl: canvas.toDataURL("image/png"),
    consumedSlidePseudos,
  };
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
  const withoutSansSerif = lowered.replace(/sans-serif/g, "");
  if (
    withoutSansSerif.includes("song") ||
    withoutSansSerif.includes("serif") ||
    withoutSansSerif.includes("ming") ||
    withoutSansSerif.includes("georgia") ||
    withoutSansSerif.includes("times")
  ) {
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
    const color = width > 0 ? resolveCssColor(cRaw) : null;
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
    const bg = resolveCssColor(st.backgroundColor);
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
  const fillParsed = resolveCssColor(fillRaw);
  const colorParsed = resolveCssColor(st.color);
  const effective = fillParsed ?? colorParsed;

  if (effective && effective.alpha > 0.1) {
    return effective;
  }

  // Walk up to find a background-clip:text gradient on this element or an ancestor
  let cur: Element | null = el;
  while (cur && cur !== slideRoot.parentElement) {
    const cst = win.getComputedStyle(cur);
    if (isBackgroundClipText(cst) && cst.backgroundImage && cst.backgroundImage !== "none") {
      const gradColor = pickGradientTextColor(cst.backgroundImage, resolveCssColor);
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
  const parsed = parseBoxShadow(rawShadow, resolveCssColor);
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
      const bg = resolveCssColor(pst.backgroundColor);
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
    const color = resolveCssColor(pst.color) ?? { hex: "FFFFFF", alpha: 1 };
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

interface EditableTextBlock {
  runs: TextRunInput[];
  box: { x: number; y: number; w: number; h: number };
  align: "left" | "center" | "right" | "justify";
  valign: "top" | "middle" | "bottom";
  lineSpacingMultiple?: number;
}

interface CapturedSlideImage {
  imageDataUrl: string;
  fallbackColor: string;
}

const RASTER_SCALE = 2;
const FOREIGN_OBJECT_TIMEOUT_MS = 6000;
const MAX_PNG_DATAURL_CHARS = 1_800_000;

/** Snapshot computed text blocks + mark exact elements/bare text nodes for selective hiding during backdrop capture. */
function collectEditableTextBlocks(
  slideEl: HTMLElement,
  win: Window,
  doc: Document,
): {
  blocks: EditableTextBlock[];
  textElements: HTMLElement[];
  clipTextElements: HTMLElement[];
  bareTextNodes: Text[];
} {
  const slideRect = slideEl.getBoundingClientRect();
  const blocks: EditableTextBlock[] = [];
  const textElements: HTMLElement[] = [];
  const clipTextElements: HTMLElement[] = [];
  const bareTextNodes: Text[] = [];
  const seenTextEls = new Set<HTMLElement>();
  const seenClipEls = new Set<HTMLElement>();
  const handledParents = new WeakSet<Node>();

  const markTreeForHiding = (el: Element) => {
    if (el.tagName.toLowerCase() === "svg") return;
    if ("style" in el) {
      const htmlEl = el as HTMLElement;
      if (!seenTextEls.has(htmlEl)) {
        seenTextEls.add(htmlEl);
        textElements.push(htmlEl);
      }
      const cst = win.getComputedStyle(htmlEl);
      if (isBackgroundClipText(cst) && !seenClipEls.has(htmlEl)) {
        seenClipEls.add(htmlEl);
        clipTextElements.push(htmlEl);
      }
    }
    for (const child of Array.from(el.children)) {
      markTreeForHiding(child);
    }
  };

  const walk = (el: Element) => {
    if (el !== slideEl && isHidden(el, win)) return;
    const tag = el.tagName.toLowerCase();
    if (tag === "svg" || tag === "style" || tag === "script" || tag === "noscript") return;

    const rect = el.getBoundingClientRect();
    const box = clampRect(rect, slideRect);
    const st = win.getComputedStyle(el);

    if (el !== slideEl) {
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
          const fontSize = parseFloat(st.fontSize) || 16;
          const lineHeight = parseFloat(st.lineHeight);
          const effectiveLineH = Number.isFinite(lineHeight) && lineHeight > 0 ? lineHeight : fontSize * 1.3;
          const contentH = Math.max(8, box.h - padT - padB);
          const hasExplicitBreak = trimmed.some((r) => r.options.breakLine);
          const isSingleLine = !hasExplicitBreak && contentH <= effectiveLineH * 1.65;
          const align = mapTextAlign(st.textAlign);
          const lineSpacingMultiple =
            Number.isFinite(lineHeight) && fontSize > 0
              ? Math.min(2.2, Math.max(1.0, lineHeight / fontSize))
              : undefined;
          const isCenteredVertically =
            isSingleLine ||
            (st.display.includes("flex") && st.alignItems === "center") ||
            (st.display.includes("grid") && (st.alignItems === "center" || st.placeItems === "center"));

          blocks.push({
            runs: trimmed,
            box: computeEditableTextBox({
              x: box.x,
              y: box.y,
              w: box.w,
              h: box.h,
              padL,
              padR,
              padT,
              padB,
              align,
              isSingleLine,
            }),
            align,
            valign: isCenteredVertically ? "middle" : "top",
            lineSpacingMultiple,
          });
          markTreeForHiding(el);
          handledParents.add(el);
          return;
        }
      }
    }

    for (const child of Array.from(el.childNodes)) {
      if (child.nodeType === Node.TEXT_NODE && !handledParents.has(el)) {
        const text = (child.textContent || "").replace(/\s+/g, " ").trim();
        if (!text) continue;
        const range = doc.createRange();
        range.selectNodeContents(child);
        const tr = range.getBoundingClientRect();
        const tBox = clampRect(tr, slideRect);
        if (!isInsideSlide(tBox)) continue;
        const color = resolveTextColor(el, slideEl, win);
        const op = effectiveOpacity(el, slideEl, win);
        const alpha = color.alpha * op;
        const fontSize = parseFloat(st.fontSize) || 16;
        const align = mapTextAlign(st.textAlign);
        blocks.push({
          runs: [
            {
              text,
              options: {
                fontSize: pxToPt(fontSize),
                fontFace: normalizePptxFont(st.fontFamily),
                bold: isBoldFontWeight(st.fontWeight),
                italic: st.fontStyle === "italic",
                color: color.hex,
                transparency: alpha < 0.99 ? alphaToTransparency(alpha) : undefined,
                underline: st.textDecorationLine.includes("underline") ? { style: "sng" } : undefined,
                strike: st.textDecorationLine.includes("line-through") ? "sngStrike" : undefined,
              },
            },
          ],
          box: computeEditableTextBox({
            x: tBox.x,
            y: tBox.y,
            w: tBox.w,
            h: tBox.h,
            padL: 0,
            padR: 0,
            padT: 0,
            padB: 0,
            align,
            isSingleLine: tBox.h <= fontSize * 1.9,
          }),
          align,
          valign: "middle",
        });
        bareTextNodes.push(child as Text);
      } else if (child.nodeType === Node.ELEMENT_NODE) {
        walk(child as Element);
      }
    }
  };

  walk(slideEl);
  return { blocks, textElements, clipTextElements, bareTextNodes };
}

/** Temporarily hide editable HTML text while preserving all boxes, 1px borders, shadows, decorative pseudos, and SVGs. */
function applySelectiveTextHiding(
  slideEl: HTMLElement,
  win: Window,
  doc: Document,
  targets: {
    textElements: HTMLElement[];
    clipTextElements: HTMLElement[];
    bareTextNodes: Text[];
  },
): () => void {
  const cleanups: Array<() => void> = [];

  // 1) Preserve SVG currentColor so hiding ancestor text never fades SVG strokes/fills
  for (const svg of Array.from(slideEl.querySelectorAll("svg"))) {
    const prevColor = svg.style.getPropertyValue("color");
    const prevPriority = svg.style.getPropertyPriority("color");
    const computedColor = win.getComputedStyle(svg).color;
    if (computedColor) {
      svg.style.setProperty("color", computedColor);
      cleanups.push(() => {
        if (prevColor) svg.style.setProperty("color", prevColor, prevPriority);
        else svg.style.removeProperty("color");
      });
    }
  }

  // 2) Mark editable text elements while locking border/outline/pseudo/marker colors so currentColor visuals stay intact
  for (const el of targets.textElements) {
    const st = win.getComputedStyle(el);
    const borderProps = [
      ["border-top-color", st.borderTopWidth, st.borderTopColor],
      ["border-right-color", st.borderRightWidth, st.borderRightColor],
      ["border-bottom-color", st.borderBottomWidth, st.borderBottomColor],
      ["border-left-color", st.borderLeftWidth, st.borderLeftColor],
    ] as const;
    for (const [prop, widthRaw, colorVal] of borderProps) {
      if ((parseFloat(widthRaw) || 0) > 0 && colorVal) {
        const prev = el.style.getPropertyValue(prop);
        const prevPrio = el.style.getPropertyPriority(prop);
        el.style.setProperty(prop, colorVal, "important");
        cleanups.push(() => {
          if (prev) el.style.setProperty(prop, prev, prevPrio);
          else el.style.removeProperty(prop);
        });
      }
    }

    for (const [pseudo, attr, varName] of [
      ["::before", "data-atoms-has-before", "--atoms-before-color"],
      ["::after", "data-atoms-has-after", "--atoms-after-color"],
    ] as const) {
      const pst = win.getComputedStyle(el, pseudo);
      if (pst && pst.content && pst.content !== "none" && pst.content !== "normal" && pst.display !== "none") {
        const prevVar = el.style.getPropertyValue(varName);
        el.setAttribute(attr, "1");
        el.style.setProperty(varName, pst.color || "inherit");
        cleanups.push(() => {
          el.removeAttribute(attr);
          if (prevVar) el.style.setProperty(varName, prevVar);
          else el.style.removeProperty(varName);
        });
      }
    }

    if (el.tagName.toLowerCase() === "li" && st.listStyleType && st.listStyleType !== "none") {
      const prevVar = el.style.getPropertyValue("--atoms-marker-color");
      const markerColor = win.getComputedStyle(el, "::marker").color || st.color || "inherit";
      el.setAttribute("data-atoms-has-marker", "1");
      el.style.setProperty("--atoms-marker-color", markerColor);
      cleanups.push(() => {
        el.removeAttribute("data-atoms-has-marker");
        if (prevVar) el.style.setProperty("--atoms-marker-color", prevVar);
        else el.style.removeProperty("--atoms-marker-color");
      });
    }

    el.setAttribute("data-atoms-text-hidden", "1");
    cleanups.push(() => el.removeAttribute("data-atoms-text-hidden"));
  }

  // 3) Neutralize background-clip:text gradients so no ghost fill or solid bar remains in the backdrop
  for (const el of targets.clipTextElements) {
    el.setAttribute("data-atoms-clip-text", "1");
    cleanups.push(() => el.removeAttribute("data-atoms-clip-text"));
  }

  // 4) Temporarily wrap bare text nodes alongside block children so sibling elements stay unaffected
  for (const node of targets.bareTextNodes) {
    const parent = node.parentNode;
    if (!parent) continue;
    const span = doc.createElement("span");
    span.setAttribute("data-atoms-text-hidden", "1");
    span.style.display = "inline";
    parent.insertBefore(span, node);
    span.appendChild(node);
    cleanups.push(() => {
      if (span.parentNode) {
        span.parentNode.insertBefore(node, span);
        span.remove();
      }
    });
  }

  const hideStyle = doc.createElement("style");
  hideStyle.setAttribute("data-atoms-hide-text", "1");
  hideStyle.textContent = `
    [data-atoms-text-hidden="1"] {
      color: transparent !important;
      text-shadow: none !important;
      text-decoration-color: transparent !important;
      caret-color: transparent !important;
    }
    [data-atoms-text-hidden="1"]:not([data-atoms-has-marker="1"]),
    [data-atoms-clip-text="1"] {
      -webkit-text-fill-color: transparent !important;
    }
    [data-atoms-clip-text="1"] {
      background-image: none !important;
      background-color: transparent !important;
    }
    [data-atoms-has-before="1"]::before {
      color: var(--atoms-before-color) !important;
      -webkit-text-fill-color: var(--atoms-before-color) !important;
    }
    [data-atoms-has-after="1"]::after {
      color: var(--atoms-after-color) !important;
      -webkit-text-fill-color: var(--atoms-after-color) !important;
    }
    [data-atoms-has-marker="1"]::marker {
      color: var(--atoms-marker-color) !important;
    }
  `;
  doc.head.appendChild(hideStyle);
  cleanups.push(() => hideStyle.remove());

  return () => {
    for (let i = cleanups.length - 1; i >= 0; i--) {
      try {
        cleanups[i]();
      } catch {
        /* ignore cleanup errors */
      }
    }
  };
}

/** Inline loaded HTML <img> elements in a cloned subtree so SVG foreignObject never drops local bitmaps. */
function inlineLoadedImages(liveRoot: Element, clonedRoot: Element) {
  const liveImgs = Array.from(liveRoot.querySelectorAll("img"));
  const clonedImgs = Array.from(clonedRoot.querySelectorAll("img"));
  const len = Math.min(liveImgs.length, clonedImgs.length);
  for (let i = 0; i < len; i++) {
    const live = liveImgs[i];
    const cloned = clonedImgs[i];
    const src = cloned.getAttribute("src") || "";
    if (!src || src.startsWith("data:")) continue;
    if (!live.complete || live.naturalWidth <= 0 || live.naturalHeight <= 0) {
      cloned.removeAttribute("src");
      continue;
    }
    try {
      const c = document.createElement("canvas");
      c.width = live.naturalWidth;
      c.height = live.naturalHeight;
      const ctx = c.getContext("2d");
      if (ctx) {
        ctx.drawImage(live, 0, 0);
        cloned.setAttribute("src", c.toDataURL("image/png"));
      }
    } catch {
      cloned.removeAttribute("src");
    }
  }
}

/**
 * Render the active 1280x720 slide using the browser's real CSS/SVG engine via SVG <foreignObject>
 * onto a 2x Retina (2560x1440) canvas. Preserves dark gradients, aurora glows, glassmorphism,
 * crisp 1px borders, shadows, decorative pseudos, and inline SVGs with 100% fidelity.
 */
async function captureSlideViaForeignObject(
  slideEl: HTMLElement,
  doc: Document,
  win: Window,
): Promise<CapturedSlideImage | null> {
  try {
    const rootClone = doc.documentElement.cloneNode(true) as HTMLElement;
    inlineLoadedImages(doc.documentElement, rootClone);

    // Strip external http(s) URLs from <style> blocks so foreignObject never stalls or taints canvas
    for (const styleEl of Array.from(rootClone.querySelectorAll("style"))) {
      if (styleEl.textContent) {
        styleEl.textContent = stripExternalCssUrls(styleEl.textContent);
      }
    }
    // Remove any scripts/links just in case
    for (const el of Array.from(rootClone.querySelectorAll("script, link"))) {
      el.remove();
    }

    // Freeze CSS animations/transitions so nothing is captured mid-fade
    const freezeStyle = doc.createElement("style");
    freezeStyle.textContent = `*,*::before,*::after{animation:none!important;transition:none!important;}`;
    const head = rootClone.querySelector("head");
    if (head) head.appendChild(freezeStyle);
    else rootClone.insertBefore(freezeStyle, rootClone.firstChild);

    const xhtml = new XMLSerializer().serializeToString(rootClone);
    const svgDataUrl = buildForeignObjectSvgDataUrl(xhtml, SLIDE_DESIGN_WIDTH, SLIDE_DESIGN_HEIGHT);

    const img = await new Promise<HTMLImageElement | null>((resolve) => {
      const el = new Image();
      let settled = false;
      const done = (val: HTMLImageElement | null) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        resolve(val);
      };
      const timer = window.setTimeout(() => done(null), FOREIGN_OBJECT_TIMEOUT_MS);
      el.onload = () => done(el);
      el.onerror = () => done(null);
      el.src = svgDataUrl;
    });
    if (!img) return null;

    const cw = SLIDE_DESIGN_WIDTH * RASTER_SCALE;
    const ch = SLIDE_DESIGN_HEIGHT * RASTER_SCALE;
    const canvas = document.createElement("canvas");
    canvas.width = cw;
    canvas.height = ch;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return null;

    // Seed with base opaque background color if available, otherwise white; real slide paints over it
    const baseBg =
      resolveCssColor(win.getComputedStyle(slideEl).backgroundColor) ??
      resolveCssColor(win.getComputedStyle(doc.body).backgroundColor) ??
      resolveCssColor(win.getComputedStyle(doc.documentElement).backgroundColor);
    ctx.fillStyle = baseBg && baseBg.alpha >= 0.99 ? rgbaCss(baseBg.hex, 1) : "#FFFFFF";
    ctx.fillRect(0, 0, cw, ch);
    ctx.drawImage(img, 0, 0, cw, ch);

    // Readback also verifies canvas is untainted and extracts true rendered background fallback hex
    const fallbackColor = sampleCanvasFallbackHex(ctx, cw, ch);
    let imageDataUrl = canvas.toDataURL("image/png");
    if (imageDataUrl.length > MAX_PNG_DATAURL_CHARS) {
      imageDataUrl = canvas.toDataURL("image/jpeg", 0.94);
    }
    return { imageDataUrl, fallbackColor };
  } catch {
    return null;
  }
}

function emitEditableTextBlocks(slide: PptxGenJS.Slide, blocks: EditableTextBlock[]) {
  for (const block of blocks) {
    slide.addText(
      block.runs.map((r) => ({ text: r.text, options: r.options })),
      {
        x: pxToInX(block.box.x),
        y: pxToInY(block.box.y),
        w: pxToInX(block.box.w),
        h: pxToInY(block.box.h),
        align: block.align,
        valign: block.valign,
        margin: 0,
        wrap: true,
        lineSpacingMultiple: block.lineSpacingMultiple,
      },
    );
  }
}

/** Legacy DOM-to-shape fallback used only if browser foreignObject capture is unavailable. */
async function renderSlideDomFallback(
    pptx: PptxGenJS,
    slide: PptxGenJS.Slide,
    slideEl: HTMLElement,
    win: Window,
    doc: Document,
) {
  const slideRect = slideEl.getBoundingClientRect();

  const { fallbackColor, imageDataUrl, consumedSlidePseudos } = resolveSlideBackground(slideEl, doc, win);
  slide.background = { color: fallbackColor };
  if (imageDataUrl) {
    slide.addImage({
      data: imageDataUrl,
      x: 0,
      y: 0,
      w: PPTX_WIDTH_IN,
      h: PPTX_HEIGHT_IN,
    });
  }

  if (!consumedSlidePseudos.has("::before")) {
    renderPseudoElement(pptx, slide, slideEl, "::before", { x: 0, y: 0, w: SLIDE_DESIGN_WIDTH, h: SLIDE_DESIGN_HEIGHT }, slideEl, win);
  }

  const handledTextParents = new WeakSet<Node>();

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
        const bg = resolveCssColor(st.backgroundColor);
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
                      width: borderPxToPt(borders.top.width),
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
              width: borderPxToPt(borders.top.width),
              transparency:
                  bc.alpha * opacity < 0.99 ? alphaToTransparency(bc.alpha * opacity) : undefined,
            },
          });
        }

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

      renderPseudoElement(pptx, slide, el, "::before", box, slideEl, win);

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
          const fontSize = parseFloat(st.fontSize) || 16;
          const lineHeight = parseFloat(st.lineHeight);
          const effectiveLineH = Number.isFinite(lineHeight) && lineHeight > 0 ? lineHeight : fontSize * 1.3;
          const isSingleLine = !trimmed.some((r) => r.options.breakLine) && Math.max(8, box.h - padT - padB) <= effectiveLineH * 1.65;
          const align = mapTextAlign(st.textAlign);
          const textBox = computeEditableTextBox({
            x: box.x,
            y: box.y,
            w: box.w,
            h: box.h,
            padL,
            padR,
            padT,
            padB,
            align,
            isSingleLine,
          });
          const lineSpacingMultiple =
              Number.isFinite(lineHeight) && fontSize > 0
                  ? Math.min(2.2, Math.max(1.0, lineHeight / fontSize))
                  : undefined;

          slide.addText(
              trimmed.map((r) => ({ text: r.text, options: r.options })),
              {
                x: pxToInX(textBox.x),
                y: pxToInY(textBox.y),
                w: pxToInX(textBox.w),
                h: pxToInY(textBox.h),
                align,
                valign: isSingleLine || (st.display.includes("flex") && st.alignItems === "center") ? "middle" : "top",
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
          w: pxToInX(Math.max(12, tBox.w + 8)),
          h: pxToInY(Math.max(12, tBox.h + 4)),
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
  if (!consumedSlidePseudos.has("::after")) {
    renderPseudoElement(pptx, slide, slideEl, "::after", { x: 0, y: 0, w: SLIDE_DESIGN_WIDTH, h: SLIDE_DESIGN_HEIGHT }, slideEl, win);
  }
}

async function renderSlideToPptx(
    pptx: PptxGenJS,
    slideEl: HTMLElement,
    win: Window,
    doc: Document,
    mode: PptxExportMode,
    note?: string,
) {
  const slide = pptx.addSlide();
  if (note && note.trim()) {
    slide.addNotes(note.trim());
  }

  if (mode === "image") {
    const captured = await captureSlideViaForeignObject(slideEl, doc, win);
    if (captured) {
      slide.background = { color: captured.fallbackColor };
      slide.addImage({
        data: captured.imageDataUrl,
        x: 0,
        y: 0,
        w: PPTX_WIDTH_IN,
        h: PPTX_HEIGHT_IN,
      });
      return;
    }
    await renderSlideDomFallback(pptx, slide, slideEl, win, doc);
    return;
  }

  // Hybrid high-fidelity editable mode (default):
  // 1) Measure exact editable HTML text blocks from the live DOM before hiding anything
  const collected = collectEditableTextBlocks(slideEl, win, doc);

  // 2) Temporarily hide only editable HTML text and capture everything else at 2x Retina via browser CSS engine
  const restore = applySelectiveTextHiding(slideEl, win, doc, collected);
  let backdrop: CapturedSlideImage | null = null;
  try {
    backdrop = await captureSlideViaForeignObject(slideEl, doc, win);
  } finally {
    restore();
  }

  if (backdrop) {
    slide.background = { color: backdrop.fallbackColor };
    slide.addImage({
      data: backdrop.imageDataUrl,
      x: 0,
      y: 0,
      w: PPTX_WIDTH_IN,
      h: PPTX_HEIGHT_IN,
    });
    // 3) Overlay native editable PPTX textboxes at exact measured positions
    emitEditableTextBlocks(slide, collected.blocks);
    return;
  }

  // Fallback if foreignObject rasterization is blocked
  await renderSlideDomFallback(pptx, slide, slideEl, win, doc);
}

/** Build a .pptx file from a sanitized HTML/CSS deck inside a no-script sandboxed iframe. */
export async function exportDeckToPptx(source: DeckSource): Promise<ExportPptxResult> {
  const mode: PptxExportMode = source.mode ?? "hybrid";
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
  iframe.style.opacity = "0";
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
      await renderSlideToPptx(pptx, el, win, doc, mode, source.speakerNotes?.[idx + 1]);
    }

    await pptx.writeFile({ fileName: source.fileName });
    return { slideCount: targets.length, fileName: source.fileName, mode };
  } finally {
    iframe.remove();
  }
}

const MAX_IMPORTED_CSS_FILES = 24;

/** Load workspace index.html + referenced local CSS files (including relative @imports) and export as .pptx. */
export async function exportProjectSlidesToPptx(
    pid: string,
    projectName: string | undefined,
    files: readonly string[],
    speakerNotes?: Record<number, string>,
    mode: PptxExportMode = "hybrid",
): Promise<ExportPptxResult> {
  const indexRes = await readProjectFile(pid, "index.html");
  const html = indexRes.content;
  const linked = extractStylesheetPaths(html);
  const availableSet = new Set(
    files.map((p) => normalizeWorkspacePath(p)).filter((p): p is string => Boolean(p)),
  );
  const visited = new Set<string>();
  const cssChunks: string[] = [];

  const loadCssRecursive = async (cssPath: string) => {
    if (visited.has(cssPath) || visited.size >= MAX_IMPORTED_CSS_FILES) return;
    if (availableSet.size > 0 && !availableSet.has(cssPath)) return;
    visited.add(cssPath);
    try {
      const res = await readProjectFile(pid, cssPath);
      const imported = extractCssImportPaths(res.content, cssPath);
      for (const imp of imported) {
        await loadCssRecursive(imp);
      }
      // Strip resolved @import statements so the browser never attempts broken relative fetches
      const stripped = res.content.replace(
        /@import\s+(?:url\(\s*(?:"[^"]*"|'[^']*'|[^)]*)\s*\)|"[^"]*"|'[^']*')[^;]*;/gi,
        "",
      );
      cssChunks.push(stripped);
    } catch {
      /* Missing optional stylesheet: skip gracefully */
    }
  };

  for (const cssPath of linked) {
    await loadCssRecursive(cssPath);
  }

  let mergedNotes: Record<number, string> | undefined = speakerNotes;
  if (availableSet.has("speech.md")) {
    try {
      const speechRes = await readProjectFile(pid, "speech.md");
      const parsed = parseSpeechMarkdown(speechRes.content);
      if (Object.keys(parsed).length > 0) {
        mergedNotes = { ...parsed };
        if (speakerNotes) {
          for (const [k, v] of Object.entries(speakerNotes)) {
            const page = Number(k);
            if (Number.isInteger(page) && page > 0 && v.trim()) {
              mergedNotes[page] = v;
            }
          }
        }
      }
    } catch {
      /* Missing optional speech.md: skip gracefully */
    }
  }

  return exportDeckToPptx({
    html,
    css: cssChunks.join("\n"),
    fileName: sanitizePptxFilename(projectName, pid),
    speakerNotes: mergedNotes,
    mode,
  });
}
