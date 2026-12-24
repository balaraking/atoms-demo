import { describe, expect, it } from "vitest";

import { goToMessage, parseFrameState, parseSlidesState, wantedPage } from "./messages";

const state = (over: object = {}) => ({
  source: "atoms-slides",
  type: "state",
  current: 1,
  total: 3,
  titles: ["a", "b", "c"],
  ...over,
});

describe("parseSlidesState", () => {
  it("接受合法状态", () => {
    expect(parseSlidesState(state())).toEqual({ current: 1, total: 3, titles: ["a", "b", "c"] });
  });

  it("页码裁剪到范围内，非数字按 1 处理", () => {
    expect(parseSlidesState(state({ current: 9 }))!.current).toBe(3);
    expect(parseSlidesState(state({ current: -2 }))!.current).toBe(1);
    expect(parseSlidesState(state({ current: "x" }))!.current).toBe(1);
  });

  it("总页数不是正整数或来源不符时忽略", () => {
    expect(parseSlidesState(state({ total: 0 }))).toBeNull();
    expect(parseSlidesState(state({ total: -1 }))).toBeNull();
    expect(parseSlidesState(state({ total: 2.5 }))).toBeNull();
    expect(parseSlidesState(state({ total: "3" }))).toBeNull();
    expect(parseSlidesState(state({ source: "atoms-preview" }))).toBeNull();
    expect(parseSlidesState(state({ type: "goTo" }))).toBeNull();
    expect(parseSlidesState("hello")).toBeNull();
    expect(parseSlidesState(null)).toBeNull();
  });

  it("标题数量与总页数对齐，非字符串置空，过长截断", () => {
    const s = parseSlidesState(state({ titles: ["ok", 7] }))!;
    expect(s.titles).toEqual(["ok", "", ""]);
    expect(parseSlidesState(state({ titles: ["x".repeat(100)] }))!.titles[0]).toHaveLength(80);
  });
});

describe("parseFrameState", () => {
  const frameWindow = {} as Window;

  it("只接受来自指定窗口的消息", () => {
    expect(parseFrameState({ source: frameWindow, data: state() } as unknown as MessageEvent, frameWindow)).toEqual({
      current: 1,
      total: 3,
      titles: ["a", "b", "c"],
    });
    expect(parseFrameState({ source: {} as Window, data: state() } as unknown as MessageEvent, frameWindow)).toBeNull();
    expect(parseFrameState({ source: frameWindow, data: state() } as unknown as MessageEvent, null)).toBeNull();
  });
});

describe("goToMessage", () => {
  it("生成跳页消息", () => {
    expect(goToMessage(2)).toEqual({ source: "atoms-slides", type: "goTo", page: 2 });
  });
});

describe("wantedPage", () => {
  it("翻过页时停在当前页并裁剪", () => {
    expect(wantedPage(true, 5, 9)).toBe(5);
    expect(wantedPage(true, 12, 9)).toBe(9);
  });

  it("没翻过页时跟到最新一页", () => {
    expect(wantedPage(false, 1, 9)).toBe(9);
  });
});
