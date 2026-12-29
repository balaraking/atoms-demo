import { describe, expect, it } from "vitest";

import {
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
} from "./pptxLayout";

describe("pptxLayout", () => {
  it("converts 1280x720 px coordinates accurately to 16:9 PPTX inches and points", () => {
    expect(pxToInX(0)).toBe(0);
    expect(pxToInX(1280)).toBeCloseTo(13.333333, 5);
    expect(pxToInY(720)).toBeCloseTo(7.5, 5);
    expect(pxToPt(16)).toBe(12);
    expect(pxToPt(32)).toBe(24);
    expect(pxToPt(2)).toBe(6);
  });

  it("parses hex, rgb, rgba, transparent, and named colors", () => {
    expect(parseCssColor("#0f172a")).toEqual({ hex: "0F172A", alpha: 1 });
    expect(parseCssColor("#fff")).toEqual({ hex: "FFFFFF", alpha: 1 });
    expect(parseCssColor("#ff000080")).toEqual({
      hex: "FF0000",
      alpha: 128 / 255,
    });
    expect(parseCssColor("rgb(15, 23, 42)")).toEqual({ hex: "0F172A", alpha: 1 });
    expect(parseCssColor("rgba(255, 255, 255, 0.2)")).toEqual({ hex: "FFFFFF", alpha: 0.2 });
    expect(parseCssColor("rgb(15 23 42 / 50%)")).toEqual({ hex: "0F172A", alpha: 0.5 });
    expect(parseCssColor("transparent")).toBeNull();
    expect(parseCssColor("rgba(0, 0, 0, 0)")).toEqual({ hex: "000000", alpha: 0 });
    expect(alphaToTransparency(1)).toBe(0);
    expect(alphaToTransparency(0.2)).toBe(80);
    expect(alphaToTransparency(0)).toBe(100);
  });

  it("maps font weights and text alignments", () => {
    expect(isBoldFontWeight("bold")).toBe(true);
    expect(isBoldFontWeight("600")).toBe(true);
    expect(isBoldFontWeight(700)).toBe(true);
    expect(isBoldFontWeight("400")).toBe(false);
    expect(isBoldFontWeight("normal")).toBe(false);
    expect(mapTextAlign("center")).toBe("center");
    expect(mapTextAlign("end")).toBe("right");
    expect(mapTextAlign("justify")).toBe("justify");
    expect(mapTextAlign("start")).toBe("left");
  });

  it("sanitizes output PPTX filenames", () => {
    expect(sanitizePptxFilename("冬季阿勒泰 7 日行程", "abc")).toBe("冬季阿勒泰 7 日行程.pptx");
    expect(sanitizePptxFilename("a/b:c*d?", "abc")).toBe("a b c d.pptx");
    expect(sanitizePptxFilename("deck.pptx", "abc")).toBe("deck.pptx");
    expect(sanitizePptxFilename("", "proj123")).toBe("proj123.pptx");
  });

  it("parses linear and radial CSS gradients", () => {
    expect(splitCssTopLevel("135deg, rgba(1,2,3,1) 0%, #ffffff 100%")).toEqual([
      "135deg",
      "rgba(1,2,3,1) 0%",
      "#ffffff 100%",
    ]);
    const lin = parseLinearGradient("linear-gradient(135deg, #0b132b 0%, #1c2541 100%)");
    expect(lin).toEqual({
      angleDeg: 135,
      stops: [
        { hex: "0B132B", alpha: 1, pos: 0 },
        { hex: "1C2541", alpha: 1, pos: 1 },
      ],
    });
    const rad = parseRadialGradient("radial-gradient(circle at 20% 30%, rgba(255,200,0,0.4) 0%, transparent 60%)");
    expect(rad?.cx).toBeCloseTo(0.2);
    expect(rad?.cy).toBeCloseTo(0.3);
    expect(rad?.stops).toEqual([
      { hex: "FFC800", alpha: 0.4, pos: 0 },
      { hex: "000000", alpha: 0, pos: 0.6 },
    ]);
  });

  it("extracts safe relative stylesheet paths only", () => {
    const html = `
      <head>
        <link rel="stylesheet" href="./styles/main.css?v=1" />
        <link rel="stylesheet" href="https://cdn.example.com/a.css" />
        <link rel="stylesheet" href="../escape.css" />
        <link rel="stylesheet" href="styles/main.css" />
        <link rel="icon" href="favicon.svg" />
      </head>
    `;
    expect(extractStylesheetPaths(html)).toEqual(["styles/main.css"]);
  });

  it("strips scripts, embeds, links, and event handlers from slide HTML", () => {
    const dirty = `<!doctype html><html><head><link rel="stylesheet" href="x.css"><script>alert(1)</script></head><body><section class="slide" onclick="evil()"><a href="javascript:alert(2)">hi</a><iframe src="https://evil"></iframe></section></body></html>`;
    const clean = sanitizeDeckHtml(dirty, "body { color: red; }");
    expect(clean).not.toMatch(/<script/i);
    expect(clean).not.toMatch(/<iframe/i);
    expect(clean).not.toMatch(/<link/i);
    expect(clean).not.toMatch(/onclick=/i);
    expect(clean).not.toMatch(/javascript:/i);
    expect(clean).not.toMatch(/background:#ffffff!important/i);
    expect(clean).toContain("body { color: red; }");
    expect(clean).toContain('class="slide"');
  });

  it("handles hsl colors, extended gradient syntax, and background-clip:text helpers", () => {
    expect(parseCssColor("hsl(220, 60%, 10%)")?.hex).toBe("0A1429");
    expect(parseCssColor("hsla(45 90% 60% / 50%)")?.alpha).toBeCloseTo(0.5);

    const interp = parseLinearGradient("linear-gradient(in srgb to bottom, #0b1630 0% 20%, #070d1b 100%)");
    expect(interp).toEqual({
      angleDeg: 180,
      stops: [
        { hex: "0B1630", alpha: 1, pos: 0 },
        { hex: "070D1B", alpha: 1, pos: 1 },
      ],
    });
    expect(parseLinearGradient("repeating-linear-gradient(1rad, #111111, #222222)")?.stops).toHaveLength(2);
    expect(parseRadialGradient("radial-gradient(circle at 20%, rgba(255,200,0,0.4), transparent 70%)")?.cx).toBeCloseTo(0.2);

    expect(isBackgroundClipText({ webkitBackgroundClip: "text" })).toBe(true);
    expect(isBackgroundClipText({ backgroundClip: "border-box" })).toBe(false);
    expect(pickGradientTextColor("linear-gradient(180deg, #ffffff 0%, #f5c451 100%)")).toEqual({
      hex: "FAE2A8",
      alpha: 1,
    });
    expect(pickGradientTextColor("linear-gradient(180deg, transparent 0%, #f5c451 100%)")).toEqual({
      hex: "F5C451",
      alpha: 1,
    });
  });

  it("parses non-inset CSS box-shadow tokens", () => {
    expect(parseBoxShadow("none")).toBeNull();
    expect(parseBoxShadow("inset 0 2px 4px rgba(0,0,0,0.2)")).toBeNull();
    expect(parseBoxShadow("0px 8px 24px rgba(15, 23, 42, 0.25)")).toEqual({
      offsetX: 0,
      offsetY: 8,
      blur: 24,
      color: { hex: "0F172A", alpha: 0.25 },
    });
    expect(parseBoxShadow("rgba(255, 255, 255, 0.5) 2px 4px 10px")).toEqual({
      offsetX: 2,
      offsetY: 4,
      blur: 10,
      color: { hex: "FFFFFF", alpha: 0.5 },
    });
  });

  it("encodes opaque square backgrounds as JPEG while keeping rounded/transparent layers PNG", () => {
    expect(
        shouldEncodeBackgroundAsJpeg({
          bgColor: { hex: "0B132B", alpha: 1 },
          bgImage: "linear-gradient(135deg, #0b132b 0%, #1c2541 100%)",
          borderRadiusPx: 0,
          isFullSlide: true,
        }),
    ).toBe(true);
    expect(
        shouldEncodeBackgroundAsJpeg({
          bgColor: null,
          bgImage: "linear-gradient(135deg, #0b132b 0%, #1c2541 100%)",
          borderRadiusPx: 0,
          isFullSlide: false,
        }),
    ).toBe(true);
    expect(
        shouldEncodeBackgroundAsJpeg({
          bgColor: { hex: "FFFFFF", alpha: 0.2 },
          bgImage: "linear-gradient(135deg, rgba(255,255,255,0.2) 0%, transparent 100%)",
          borderRadiusPx: 0,
          isFullSlide: false,
        }),
    ).toBe(false);
    expect(
        shouldEncodeBackgroundAsJpeg({
          bgColor: { hex: "0B132B", alpha: 1 },
          bgImage: "linear-gradient(135deg, #0b132b 0%, #1c2541 100%)",
          borderRadiusPx: 16,
          isFullSlide: false,
        }),
    ).toBe(false);
  });

  it("preserves px stop positions and explicit radii for snow/dot patterns instead of stretching them", () => {
    const snowDot = parseRadialGradient("radial-gradient(circle, rgba(255,255,255,0.6) 1px, transparent 1px)");
    expect(snowDot?.stops).toEqual([
      { hex: "FFFFFF", alpha: 0.6, pos: null, posPx: 1 },
      { hex: "000000", alpha: 0, pos: null, posPx: 1 },
    ]);

    const sizedGlow = parseRadialGradient("radial-gradient(200px 160px at 20% 30%, rgba(125,211,252,0.3), transparent 70%)");
    expect(sizedGlow?.cx).toBeCloseTo(0.2);
    expect(sizedGlow?.cy).toBeCloseTo(0.3);
    expect(sizedGlow?.rxPx).toBe(200);
    expect(sizedGlow?.ryPx).toBe(160);

    const gridLine = parseLinearGradient("linear-gradient(90deg, rgba(255,255,255,0.1) 1px, transparent 1px)");
    expect(gridLine?.stops).toEqual([
      { hex: "FFFFFF", alpha: 0.1, pos: null, posPx: 1 },
      { hex: "000000", alpha: 0, pos: null, posPx: 1 },
    ]);
  });

  it("parses tiled background-size dimensions and ignores full-bleed keywords", () => {
    expect(parseBackgroundSizeTile("60px 60px", 1280, 720)).toEqual({ w: 60, h: 60 });
    expect(parseBackgroundSizeTile("120px", 1280, 720)).toEqual({ w: 120, h: 120 });
    expect(parseBackgroundSizeTile("25% 50%", 1280, 720)).toEqual({ w: 320, h: 360 });
    expect(parseBackgroundSizeTile("auto", 1280, 720)).toBeNull();
    expect(parseBackgroundSizeTile("cover", 1280, 720)).toBeNull();
    expect(parseBackgroundSizeTile("100% 100%", 1280, 720)).toBeNull();
  });

  it("extracts safe relative CSS @import paths and blocks external/traversal imports", () => {
    const css = `
      @import "./tokens.css?v=2";
      @import url("theme/dark.css");
      @import url(https://cdn.example.com/reset.css);
      @import url("data:text/css,body{}");
      @import "../../outside.css";
      @import "./tokens.css";
    `;
    expect(extractCssImportPaths(css, "styles/main.css")).toEqual([
      "styles/tokens.css",
      "styles/theme/dark.css",
    ]);
  });

  it("parses dark named colors and supports custom CSS Color 4 resolver callbacks", () => {
    expect(parseCssColor("navy")).toEqual({ hex: "000080", alpha: 1 });
    expect(parseCssColor("midnightblue")).toEqual({ hex: "191970", alpha: 1 });
    expect(parseCssColor("darkslateblue")).toEqual({ hex: "483D8B", alpha: 1 });

    const mockResolver = (raw: string) =>
      raw.startsWith("oklch(") ? { hex: "081426", alpha: 1 } : null;
    const grad = parseLinearGradient("linear-gradient(160deg in oklch, oklch(0.18 0.05 260) 0%, #070d1b 100%)", mockResolver);
    expect(grad).toEqual({
      angleDeg: 160,
      stops: [
        { hex: "081426", alpha: 1, pos: 0 },
        { hex: "070D1B", alpha: 1, pos: 1 },
      ],
    });
    expect(parseBoxShadow("0px 10px 24px oklch(0.18 0.05 260)", mockResolver)).toEqual({
      offsetX: 0,
      offsetY: 10,
      blur: 24,
      color: { hex: "081426", alpha: 1 },
    });
  });

  it("converts thin CSS borders accurately without 6pt font-size floor", () => {
    expect(borderPxToPt(1)).toBe(0.75);
    expect(borderPxToPt(1.5)).toBe(1.25);
    expect(borderPxToPt(2)).toBe(1.5);
    expect(borderPxToPt(0.5)).toBe(0.5);
  });

  it("adds safe alignment-aware cushions for editable PPTX text boxes", () => {
    const centered = computeEditableTextBox({
      x: 500,
      y: 420,
      w: 120,
      h: 36,
      padL: 16,
      padR: 16,
      padT: 6,
      padB: 6,
      align: "center",
      isSingleLine: true,
    });
    // Keeps horizontal center identical while expanding width to prevent CJK pill wrap
    expect(centered.x + centered.w / 2).toBeCloseTo(560, 5);
    expect(centered.w).toBeGreaterThan(88);
    expect(centered.h).toBeGreaterThan(24);
  });

  it("strips external http(s) URLs from CSS and builds safe foreignObject SVG data URLs", () => {
    const css = `
      @import url("https://fonts.googleapis.com/css2?family=Noto+Serif+SC");
      .hero { background: url(https://cdn.example.com/bg.png), linear-gradient(#071225, #0d1f3c); }
      .ok { background: url("data:image/png;base64,AAA"); }
    `;
    const cleaned = stripExternalCssUrls(css);
    expect(cleaned).not.toContain("fonts.googleapis.com");
    expect(cleaned).not.toContain("cdn.example.com");
    expect(cleaned).toContain("linear-gradient(#071225, #0d1f3c)");
    expect(cleaned).toContain("data:image/png;base64,AAA");

    const url = buildForeignObjectSvgDataUrl('<html xmlns="http://www.w3.org/1999/xhtml"><body>#123</body></html>');
    expect(url.startsWith("data:image/svg+xml;charset=utf-8,")).toBe(true);
    expect(url).not.toContain("#");
    expect(decodeURIComponent(url)).toContain('<foreignObject width="1280" height="720"');
  });

  it("parses Codex PPT speech.md headings into 1-based speaker notes", () => {
    const md = `
# 冬季阿勒泰讲稿（会被忽略）

## Slide 1: 封面
大家好，今天我们用 7 天路线带大家看阿勒泰的冬天。

接下来先从整体环线讲起。

## Slide 2
我们先看左边这张北疆雪环线示意图。

### 第 3 页：装备清单
极寒天气下，分层穿衣比单纯堆厚度更有效。
    `;
    expect(parseSpeechMarkdown(md)).toEqual({
      1: "大家好，今天我们用 7 天路线带大家看阿勒泰的冬天。\n\n接下来先从整体环线讲起。",
      2: "我们先看左边这张北疆雪环线示意图。",
      3: "极寒天气下，分层穿衣比单纯堆厚度更有效。",
    });
  });
});
