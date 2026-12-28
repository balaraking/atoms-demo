import { normalizeWorkspacePath } from "../stores/agui";

export const SLIDE_DESIGN_WIDTH = 1280;
export const SLIDE_DESIGN_HEIGHT = 720;
export const PPTX_WIDTH_IN = 13.333333;
export const PPTX_HEIGHT_IN = 7.5;

export interface ParsedColor {
  /** 6-char uppercase hex without leading '#', e.g. "1E293B" */
  hex: string;
  /** 0..1 opacity */
  alpha: number;
}

export interface GradientStop {
  hex: string;
  alpha: number;
  /** 0..1 position; null if unspecified */
  pos: number | null;
}

export interface ParsedLinearGradient {
  angleDeg: number;
  stops: GradientStop[];
}

export interface ParsedRadialGradient {
  cx: number;
  cy: number;
  stops: GradientStop[];
}

export function pxToInX(px: number): number {
  return (px / SLIDE_DESIGN_WIDTH) * PPTX_WIDTH_IN;
}

export function pxToInY(px: number): number {
  return (px / SLIDE_DESIGN_HEIGHT) * PPTX_HEIGHT_IN;
}

export function pxToPt(px: number): number {
  if (!Number.isFinite(px) || px <= 0) return 12;
  return Math.max(6, Math.round(px * 0.75 * 2) / 2);
}

export function alphaToTransparency(alpha: number): number {
  const clamped = Math.min(1, Math.max(0, alpha));
  return Math.round((1 - clamped) * 100);
}

function byteToHex(v: number): string {
  return Math.min(255, Math.max(0, Math.round(v)))
      .toString(16)
      .toUpperCase()
      .padStart(2, "0");
}

export function parseCssColor(raw: string | null | undefined): ParsedColor | null {
  if (!raw) return null;
  const s = raw.trim().toLowerCase();
  if (!s || s === "transparent" || s === "none") return null;

  if (s.startsWith("#")) {
    const hex = s.slice(1);
    if (hex.length === 3 || hex.length === 4) {
      const r = hex[0] + hex[0];
      const g = hex[1] + hex[1];
      const b = hex[2] + hex[2];
      const a = hex.length === 4 ? parseInt(hex[3] + hex[3], 16) / 255 : 1;
      if (/^[0-9a-f]{6}$/.test(r + g + b)) {
        return { hex: (r + g + b).toUpperCase(), alpha: a };
      }
      return null;
    }
    if (hex.length === 6 || hex.length === 8) {
      const rgb = hex.slice(0, 6);
      const a = hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1;
      if (/^[0-9a-f]{6}$/.test(rgb)) {
        return { hex: rgb.toUpperCase(), alpha: a };
      }
      return null;
    }
    return null;
  }

  const rgbMatch = s.match(
      /^rgba?\(\s*([\d.]+)\s*[,\s]\s*([\d.]+)\s*[,\s]\s*([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/,
  );
  if (rgbMatch) {
    const r = Number(rgbMatch[1]);
    const g = Number(rgbMatch[2]);
    const b = Number(rgbMatch[3]);
    let a = 1;
    if (rgbMatch[4] !== undefined) {
      a = rgbMatch[4].endsWith("%") ? Number(rgbMatch[4].slice(0, -1)) / 100 : Number(rgbMatch[4]);
    }
    if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b) || !Number.isFinite(a)) {
      return null;
    }
    return {
      hex: byteToHex(r) + byteToHex(g) + byteToHex(b),
      alpha: Math.min(1, Math.max(0, a)),
    };
  }

  const hslMatch = s.match(
      /^hsla?\(\s*(-?[\d.]+)(?:deg|turn|rad)?\s*[,\s]\s*([\d.]+)%\s*[,\s]\s*([\d.]+)%(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/,
  );
  if (hslMatch) {
    const h = (((Number(hslMatch[1]) % 360) + 360) % 360) / 360;
    const sat = Math.min(1, Math.max(0, Number(hslMatch[2]) / 100));
    const lit = Math.min(1, Math.max(0, Number(hslMatch[3]) / 100));
    let a = 1;
    if (hslMatch[4] !== undefined) {
      a = hslMatch[4].endsWith("%") ? Number(hslMatch[4].slice(0, -1)) / 100 : Number(hslMatch[4]);
    }
    if (Number.isFinite(h) && Number.isFinite(sat) && Number.isFinite(lit) && Number.isFinite(a)) {
      const hue2rgb = (p: number, q: number, t: number) => {
        let tt = t;
        if (tt < 0) tt += 1;
        if (tt > 1) tt -= 1;
        if (tt < 1 / 6) return p + (q - p) * 6 * tt;
        if (tt < 1 / 2) return q;
        if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
        return p;
      };
      const q = lit < 0.5 ? lit * (1 + sat) : lit + sat - lit * sat;
      const p = 2 * lit - q;
      const r = sat === 0 ? lit : hue2rgb(p, q, h + 1 / 3);
      const g = sat === 0 ? lit : hue2rgb(p, q, h);
      const b = sat === 0 ? lit : hue2rgb(p, q, h - 1 / 3);
      return {
        hex: byteToHex(r * 255) + byteToHex(g * 255) + byteToHex(b * 255),
        alpha: Math.min(1, Math.max(0, a)),
      };
    }
    return null;
  }

  if (s === "white") return { hex: "FFFFFF", alpha: 1 };
  if (s === "black") return { hex: "000000", alpha: 1 };
  return null;
}

export function isBoldFontWeight(weight: string | number | null | undefined): boolean {
  if (typeof weight === "number") return weight >= 600;
  if (!weight) return false;
  const w = String(weight).trim().toLowerCase();
  if (w === "bold" || w === "bolder") return true;
  const n = Number(w);
  return Number.isFinite(n) && n >= 600;
}

export function mapTextAlign(align: string | null | undefined): "left" | "center" | "right" | "justify" {
  switch ((align || "").trim().toLowerCase()) {
    case "center":
      return "center";
    case "right":
    case "end":
      return "right";
    case "justify":
      return "justify";
    default:
      return "left";
  }
}

export function sanitizePptxFilename(name: string | null | undefined, fallbackId: string): string {
  const cleaned = (name || "")
      .replace(/[\\/:*?"<>|\x00-\x1f]/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 80);
  const base = cleaned || fallbackId || "presentation";
  return base.toLowerCase().endsWith(".pptx") ? base : `${base}.pptx`;
}

/** Split top-level comma-separated CSS function arguments, respecting nested parentheses. */
export function splitCssTopLevel(input: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (ch === "(") depth++;
    else if (ch === ")") depth = Math.max(0, depth - 1);
    else if (ch === "," && depth === 0) {
      const seg = input.slice(start, i).trim();
      if (seg) parts.push(seg);
      start = i + 1;
    }
  }
  const tail = input.slice(start).trim();
  if (tail) parts.push(tail);
  return parts;
}

function parseColorStop(seg: string): GradientStop | null {
  const s = seg.trim();
  // Support optional trailing stop position(s), e.g. "rgba(1,2,3,0.5) 45%" or "#fff 0% 25%"
  const posMatch = s.match(/(?:\s+(-?[\d.]+)(%|px))?(?:\s+(-?[\d.]+)(%|px))?$/);
  let pos: number | null = null;
  let colorStr = s;
  if (posMatch && posMatch[0] && posMatch.index !== undefined) {
    // Only treat trailing % tokens as stop positions; px falls back to auto-spread (null)
    if (posMatch[2] === "%") {
      pos = Math.min(1, Math.max(0, Number(posMatch[1]) / 100));
    } else if (posMatch[4] === "%") {
      pos = Math.min(1, Math.max(0, Number(posMatch[3]) / 100));
    }
    colorStr = s.slice(0, posMatch.index).trim();
  }
  if (!colorStr) return null;
  if (colorStr.toLowerCase() === "transparent") {
    return { hex: "000000", alpha: 0, pos };
  }
  const color = parseCssColor(colorStr);
  if (!color) return null;
  return { hex: color.hex, alpha: color.alpha, pos };
}

function normalizeStops(stops: GradientStop[]): GradientStop[] {
  if (stops.length === 0) return [];
  if (stops.length === 1) return [{ ...stops[0], pos: 0 }, { ...stops[0], pos: 1 }];
  const out = stops.map((s) => ({ ...s }));
  if (out[0].pos === null) out[0].pos = 0;
  if (out[out.length - 1].pos === null) out[out.length - 1].pos = 1;
  let i = 0;
  while (i < out.length) {
    if (out[i].pos !== null) {
      i++;
      continue;
    }
    const startIdx = i - 1;
    let endIdx = i;
    while (endIdx < out.length && out[endIdx].pos === null) endIdx++;
    const p0 = out[startIdx].pos ?? 0;
    const p1 = out[endIdx].pos ?? 1;
    const span = endIdx - startIdx;
    for (let k = 1; k < span; k++) {
      out[startIdx + k].pos = p0 + ((p1 - p0) * k) / span;
    }
    i = endIdx + 1;
  }
  return out;
}

function directionToAngleDeg(raw: string): number | null {
  // Strip optional CSS Color 4 interpolation method, e.g. "in oklch to bottom"
  const d = raw.trim().toLowerCase().replace(/^in\s+[\w-]+(?:\s+[\w-]+\s+hue)?\s*/, "");
  const deg = d.match(/^(-?[\d.]+)deg$/);
  if (deg) return Number(deg[1]);
  const turn = d.match(/^(-?[\d.]+)turn$/);
  if (turn) return Number(turn[1]) * 360;
  const rad = d.match(/^(-?[\d.]+)rad$/);
  if (rad) return (Number(rad[1]) * 180) / Math.PI;
  const grad = d.match(/^(-?[\d.]+)grad$/);
  if (grad) return Number(grad[1]) * 0.9;
  if (!d.startsWith("to ")) return null;
  const dirs = new Set(d.slice(3).trim().split(/\s+/));
  if (dirs.has("top") && dirs.has("right")) return 45;
  if (dirs.has("bottom") && dirs.has("right")) return 135;
  if (dirs.has("bottom") && dirs.has("left")) return 225;
  if (dirs.has("top") && dirs.has("left")) return 315;
  if (dirs.has("top")) return 0;
  if (dirs.has("right")) return 90;
  if (dirs.has("bottom")) return 180;
  if (dirs.has("left")) return 270;
  return null;
}

export function parseLinearGradient(layer: string): ParsedLinearGradient | null {
  const match = layer.trim().match(/^(?:repeating-)?linear-gradient\(([\s\S]*)\)$/i);
  if (!match) return null;
  const args = splitCssTopLevel(match[1]);
  if (args.length < 2) return null;
  let angleDeg = 180;
  let startIdx = 0;
  const maybeAngle = directionToAngleDeg(args[0]);
  if (maybeAngle !== null) {
    angleDeg = maybeAngle;
    startIdx = 1;
  } else if (/^in\s+/i.test(args[0].trim())) {
    startIdx = 1;
  }
  const stops = normalizeStops(
      args
          .slice(startIdx)
          .map(parseColorStop)
          .filter((s): s is GradientStop => s !== null),
  );
  if (stops.length < 2) return null;
  return { angleDeg, stops };
}

export function parseRadialGradient(layer: string): ParsedRadialGradient | null {
  const match = layer.trim().match(/^(?:repeating-)?radial-gradient\(([\s\S]*)\)$/i);
  if (!match) return null;
  const args = splitCssTopLevel(match[1]);
  if (args.length < 2) return null;
  let cx = 0.5;
  let cy = 0.5;
  let startIdx = 0;
  const firstColor = parseColorStop(args[0]);
  if (!firstColor) {
    startIdx = 1;
    const atMatch = args[0].match(/at\s+(-?[\d.]+%|-?[\d.]+px|\w+)(?:\s+(-?[\d.]+%|-?[\d.]+px|\w+))?/i);
    if (atMatch) {
      const toFrac = (v: string | undefined, axis: "x" | "y"): number => {
        if (!v) return 0.5;
        const l = v.toLowerCase();
        if (l.endsWith("%")) return Math.min(1, Math.max(0, Number(l.slice(0, -1)) / 100));
        if (l.endsWith("px")) {
          const dim = axis === "x" ? SLIDE_DESIGN_WIDTH : SLIDE_DESIGN_HEIGHT;
          return Math.min(1, Math.max(0, Number(l.slice(0, -2)) / dim));
        }
        if (l === "left" || l === "top") return 0;
        if (l === "right" || l === "bottom") return 1;
        return 0.5;
      };
      cx = toFrac(atMatch[1], "x");
      cy = toFrac(atMatch[2], "y");
    }
  }
  const stops = normalizeStops(
      args
          .slice(startIdx)
          .map(parseColorStop)
          .filter((s): s is GradientStop => s !== null),
  );
  if (stops.length < 2) return null;
  return { cx, cy, stops };
}

/** Detect CSS gradient-clipped text (background-clip: text) so it is not painted as a solid box. */
export function isBackgroundClipText(style: {
  backgroundClip?: string | null;
  webkitBackgroundClip?: string | null;
}): boolean {
  const clip = (style.backgroundClip || "").toLowerCase();
  const wclip = (style.webkitBackgroundClip || "").toLowerCase();
  return clip.split(",").some((p) => p.trim() === "text") || wclip.split(",").some((p) => p.trim() === "text");
}

/** Pick a readable solid PPTX color approximating a CSS gradient used for background-clip: text. */
export function pickGradientTextColor(bgImage: string | null | undefined): ParsedColor | null {
  if (!bgImage || bgImage === "none") return null;
  for (const layer of splitCssTopLevel(bgImage)) {
    const grad = parseLinearGradient(layer) ?? parseRadialGradient(layer);
    if (!grad) continue;
    const visible = grad.stops.filter((s) => s.alpha > 0.1);
    if (visible.length === 0) continue;
    if (visible.length === 1) return { hex: visible[0].hex, alpha: visible[0].alpha };
    // Average the first and last visible stops for a balanced editable text color
    const a = visible[0];
    const b = visible[visible.length - 1];
    const r = (parseInt(a.hex.slice(0, 2), 16) + parseInt(b.hex.slice(0, 2), 16)) / 2;
    const g = (parseInt(a.hex.slice(2, 4), 16) + parseInt(b.hex.slice(2, 4), 16)) / 2;
    const bl = (parseInt(a.hex.slice(4, 6), 16) + parseInt(b.hex.slice(4, 6), 16)) / 2;
    return {
      hex: byteToHex(r) + byteToHex(g) + byteToHex(bl),
      alpha: Math.min(1, (a.alpha + b.alpha) / 2),
    };
  }
  return null;
}

/** Extract safe relative stylesheet paths from HTML <link rel="stylesheet" href="...">. */
export function extractStylesheetPaths(html: string): string[] {
  const paths: string[] = [];
  const seen = new Set<string>();
  const linkRe = /<link\b[^>]*>/gi;
  let m: RegExpExecArray | null;
  while ((m = linkRe.exec(html)) !== null) {
    const tag = m[0];
    if (!/\brel\s*=\s*["']?stylesheet\b/i.test(tag)) continue;
    const hrefMatch = tag.match(/\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
    const rawHref = (hrefMatch?.[1] ?? hrefMatch?.[2] ?? hrefMatch?.[3] ?? "").trim();
    if (!rawHref) continue;
    if (/^(?:https?:|data:|javascript:|\/\/)/i.test(rawHref)) continue;
    const withoutQuery = rawHref.split(/[?#]/)[0];
    const norm = normalizeWorkspacePath(withoutQuery);
    if (norm && !seen.has(norm)) {
      seen.add(norm);
      paths.push(norm);
    }
  }
  return paths;
}

/** Strip executable scripts, embeds, external links, and inline event handlers from untrusted slide HTML. */
export function sanitizeDeckHtml(rawHtml: string, inlinedCss: string): string {
  let out = rawHtml
      .replace(/<script\b[\s\S]*?<\/script\s*>/gi, "")
      .replace(/<script\b[^>]*\/?>/gi, "")
      .replace(/<iframe\b[\s\S]*?<\/iframe\s*>/gi, "")
      .replace(/<iframe\b[^>]*\/?>/gi, "")
      .replace(/<object\b[\s\S]*?<\/object\s*>/gi, "")
      .replace(/<embed\b[^>]*\/?>/gi, "")
      .replace(/<link\b[^>]*>/gi, "")
      .replace(/<base\b[^>]*>/gi, "")
      .replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "")
      .replace(/(\b(?:href|src|xlink:href)\s*=\s*)(["'])\s*javascript:[^"']*\2/gi, '$1$2#$2');

  const safeCss = inlinedCss.replace(/<\/style/gi, "<\\/style");
  const injectedStyle =
      `<style data-atoms-export="1">${safeCss}\n` +
      `html,body{margin:0!important;padding:0!important;width:${SLIDE_DESIGN_WIDTH}px!important;height:${SLIDE_DESIGN_HEIGHT}px!important;overflow:hidden!important}\n` +
      `.atoms-export-hidden{display:none!important}\n` +
      `section.slide{position:absolute!important;left:0!important;top:0!important;width:${SLIDE_DESIGN_WIDTH}px!important;height:${SLIDE_DESIGN_HEIGHT}px!important;margin:0!important;overflow:hidden!important;box-sizing:border-box!important}\n` +
      `</style>`;

  if (/<\/head\s*>/i.test(out)) {
    return out.replace(/<\/head\s*>/i, `${injectedStyle}</head>`);
  }
  return `<!doctype html><html><head><meta charset="utf-8">${injectedStyle}</head><body>${out}</body></html>`;
}

export interface ParsedBoxShadow {
  offsetX: number;
  offsetY: number;
  blur: number;
  color: ParsedColor;
}

/** Parse the first non-inset CSS box-shadow into numeric offsets/blur and color. */
export function parseBoxShadow(raw: string | null | undefined): ParsedBoxShadow | null {
  if (!raw || raw === "none") return null;
  const parts = splitCssTopLevel(raw);
  for (const part of parts) {
    const s = part.trim();
    if (!s || /\binset\b/i.test(s)) continue;
    // Extract color token (rgb/rgba/hsl/hex) first so numeric parsing only sees lengths.
    const colorMatch = s.match(/(rgba?\([^)]+\)|#[0-9a-fA-F]{3,8})/);
    const color = colorMatch ? parseCssColor(colorMatch[1]) : parseCssColor(s.split(/\s+/)[0]);
    if (!color || color.alpha <= 0.01) continue;
    const withoutColor = colorMatch ? s.replace(colorMatch[0], " ").trim() : s;
    const lengths = [...withoutColor.matchAll(/(-?[\d.]+)px/g)].map((m) => Number(m[1]));
    if (lengths.length < 2) continue;
    const [offsetX, offsetY, blur = 0] = lengths;
    if (Math.abs(offsetX) < 0.1 && Math.abs(offsetY) < 0.1 && blur < 0.5) continue;
    return { offsetX, offsetY, blur: Math.max(0, blur), color };
  }
  return null;
}

/** Decide whether a canvas background can be safely encoded as JPEG (opaque, square corners). */
export function shouldEncodeBackgroundAsJpeg(opts: {
  bgColor: ParsedColor | null;
  bgImage: string;
  borderRadiusPx: number;
  isFullSlide?: boolean;
}): boolean {
  if (opts.borderRadiusPx > 0.5) return false;
  const hasOpaqueColor = opts.bgColor !== null && opts.bgColor.alpha >= 0.99;
  if (!opts.bgImage || opts.bgImage === "none") {
    return Boolean(opts.isFullSlide && hasOpaqueColor);
  }
  const layers = splitCssTopLevel(opts.bgImage);
  if (layers.length === 0) return hasOpaqueColor;
  // Base layer must be opaque (or full-slide canvas filled white beneath) for JPEG without alpha halo.
  if (hasOpaqueColor) return true;
  if (opts.isFullSlide) return true;
  // Otherwise ensure bottom-most linear gradient has exclusively opaque stops.
  const bottom = layers[layers.length - 1];
  const lin = parseLinearGradient(bottom);
  if (lin && lin.stops.every((s) => s.alpha >= 0.99)) return true;
  return false;
}
