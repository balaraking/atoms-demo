import { describe, expect, it } from "vitest";

import { SLIDE_STYLES, buildSlidesFirstMessage } from "./home";

describe("buildSlidesFirstMessage", () => {
  it("未选风格时原样返回", () => {
    expect(buildSlidesFirstMessage("去阿勒泰7天游玩的行程规划", null)).toBe("去阿勒泰7天游玩的行程规划");
  });

  it("选了风格时在末尾追加一行", () => {
    expect(buildSlidesFirstMessage("行程规划", "festive")).toBe("行程规划\n\n视觉风格偏好：节日");
  });

  it("四种风格都有对应文案", () => {
    expect(SLIDE_STYLES.map((s) => s.id)).toEqual(["minimal", "business", "festive", "academic"]);
    expect(SLIDE_STYLES.map((s) => s.label)).toEqual(["极简", "商务", "节日", "学术"]);
  });
});
