import { createPinia, setActivePinia } from "pinia";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import * as api from "../api";
import { useProjectTitlesStore } from "./projectTitles";

describe("useProjectTitlesStore", () => {
  beforeEach(() => {
    setActivePinia(createPinia());
  });

  afterEach(() => {
    useProjectTitlesStore().reset();
    vi.restoreAllMocks();
  });

  it("异步总结标题后更新 resolved、清空 generating 并递增 version，且同项目并发去重", async () => {
    let resolveReq!: (val: any) => void;
    const spy = vi.spyOn(api, "summarizeProjectTitle").mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveReq = resolve;
        }),
    );

    const store = useProjectTitlesStore();
    const p1 = store.startAutoTitle("p-1", {
      message: "请帮我做一个经典的魂斗罗第一关像素射击游戏",
      mode: "engineer",
      model: null,
    });
    const p2 = store.startAutoTitle("p-1", {
      message: "请帮我做一个经典的魂斗罗第一关像素射击游戏",
      mode: "engineer",
      model: null,
    });

    expect(spy).toHaveBeenCalledTimes(1);
    expect(store.isGenerating("p-1")).toBe(true);

    resolveReq({
      id: "p-1",
      name: "魂斗罗第一关像素射击游戏",
      mode: "engineer",
      model: null,
      auto_title: false,
      created_at: "2026-12-29T00:00:00Z",
      updated_at: "2026-12-29T00:00:01Z",
    });

    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1).toBe("魂斗罗第一关像素射击游戏");
    expect(r2).toBe("魂斗罗第一关像素射击游戏");
    expect(store.isGenerating("p-1")).toBe(false);
    expect(store.titleOf("p-1")).toBe("魂斗罗第一关像素射击游戏");
    expect(store.version).toBe(1);
  });

  it("接口失败时静默结束 generating 状态，不抛出未捕获异常", async () => {
    vi.spyOn(api, "summarizeProjectTitle").mockRejectedValue(new Error("network down"));

    const store = useProjectTitlesStore();
    const res = await store.startAutoTitle("p-2", {
      message: "做一个记账工具",
      mode: "engineer",
    });

    expect(res).toBeNull();
    expect(store.isGenerating("p-2")).toBe(false);
    expect(store.titleOf("p-2")).toBeUndefined();
  });

  it("applyTitleUpdate 能即时广播来自 SSE 或手动重命名的标题", () => {
    const store = useProjectTitlesStore();
    store.generating = { "p-3": true };
    store.applyTitleUpdate("p-3", "阿勒泰7天游行程规划演示");

    expect(store.isGenerating("p-3")).toBe(false);
    expect(store.titleOf("p-3")).toBe("阿勒泰7天游行程规划演示");
    expect(store.version).toBe(1);
  });
});
