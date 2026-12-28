import { describe, expect, it } from "vitest";

import {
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
});
