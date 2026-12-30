import { describe, expect, it, vi } from "vitest";

import {
  hasIndexHtml,
  isPreviewResponseReady,
  probePreviewReady,
  resolvePreviewPageLabel,
  resolvePreviewPlaceholder,
  resolveSandboxPreviewState,
  shouldShowPreviewFrame,
} from "./previewState";

describe("previewState", () => {
  it("hasIndexHtml detects normalized index.html entry file", () => {
    expect(hasIndexHtml([])).toBe(false);
    expect(hasIndexHtml(null)).toBe(false);
    expect(hasIndexHtml(["README.md", "src/main.js"])).toBe(false);
    expect(hasIndexHtml(["src/index.html"])).toBe(false);
    expect(hasIndexHtml(["index.html"])).toBe(true);
    expect(hasIndexHtml(["./index.html", "style.css"])).toBe(true);
    expect(hasIndexHtml(["/index.html"])).toBe(true);
  });

  it("resolvePreviewPlaceholder returns blank while loading and matches Figure 2 style states", () => {
    expect(resolvePreviewPlaceholder({ loading: true, runActive: false })).toBe("");
    expect(resolvePreviewPlaceholder({ loading: true, runActive: true })).toBe("");
    expect(resolvePreviewPlaceholder({ runActive: false })).toBe("在左侧输入需求，开始构建应用");
    expect(resolvePreviewPlaceholder({ runActive: true })).toBe("正在生成应用…");
    expect(resolvePreviewPlaceholder({ runActive: false, kind: "slides" })).toBe(
      "在左侧输入需求，开始生成幻灯片",
    );
    expect(resolvePreviewPlaceholder({ runActive: true, kind: "slides" })).toBe(
      "正在生成幻灯片…",
    );
  });

  it("shouldShowPreviewFrame requires both index presence and a successful probe", () => {
    expect(shouldShowPreviewFrame({ hasIndex: false, probeOk: false })).toBe(false);
    expect(shouldShowPreviewFrame({ hasIndex: true, probeOk: false })).toBe(false);
    expect(shouldShowPreviewFrame({ hasIndex: false, probeOk: true })).toBe(false);
    expect(shouldShowPreviewFrame({ hasIndex: true, probeOk: true })).toBe(true);
  });

  it("isPreviewResponseReady accepts 200 HTML and rejects 404 or JSON responses", () => {
    expect(
      isPreviewResponseReady(new Response("", { status: 200, headers: { "content-type": "text/html; charset=utf-8" } })),
    ).toBe(true);
    expect(
      isPreviewResponseReady({ ok: true, headers: new Headers() }),
    ).toBe(true);
    expect(
      isPreviewResponseReady(new Response("", { status: 200 })),
    ).toBe(false);
    expect(
      isPreviewResponseReady(new Response('{"detail":"文件不存在"}', { status: 404, headers: { "content-type": "application/json" } })),
    ).toBe(false);
    expect(
      isPreviewResponseReady(new Response('{"detail":"文件不存在"}', { status: 200, headers: { "content-type": "application/json" } })),
    ).toBe(false);
  });

  it("resolvePreviewPageLabel prefers document title, then route, then project name", () => {
    expect(
      resolvePreviewPageLabel({
        title: "工单系统",
        path: "/sandbox-preview/abc123/",
        hash: "#/issues",
        projectTitle: "Demo",
      }),
    ).toBe("工单系统");
    expect(
      resolvePreviewPageLabel({
        title: "",
        path: "/sandbox-preview/abc123/",
        hash: "#/settings?tab=1",
        projectTitle: "Demo",
      }),
    ).toBe("settings");
    expect(
      resolvePreviewPageLabel({
        title: "",
        path: "/preview/abc123/about.html",
        projectTitle: "Demo",
      }),
    ).toBe("about.html");
    expect(
      resolvePreviewPageLabel({
        title: "",
        path: "/sandbox-preview/abc123/index.html",
        projectTitle: "2048小游戏",
      }),
    ).toBe("2048小游戏");
    expect(
      resolvePreviewPageLabel({
        title: "",
        path: "/preview/abc123/",
        projectTitle: "加载中…",
      }),
    ).toBe("首页");
  });

  it("probePreviewReady sends a no-store HEAD request and handles failures safely", async () => {
    const okFetch = vi.fn(
      async () =>
        new Response("", {
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8" },
        }),
    );
    expect(await probePreviewReady("abc123", undefined, okFetch as unknown as typeof fetch)).toBe(true);
    expect(okFetch).toHaveBeenCalledWith("/preview/abc123/", {
      method: "HEAD",
      cache: "no-store",
      signal: undefined,
    });

    const missingFetch = vi.fn(
      async () => new Response('{"detail":"文件不存在"}', { status: 404 }),
    );
    expect(await probePreviewReady("abc123", undefined, missingFetch as unknown as typeof fetch)).toBe(false);

    const errFetch = vi.fn(async () => {
      throw new Error("network down");
    });
    expect(await probePreviewReady("abc123", undefined, errFetch as unknown as typeof fetch)).toBe(false);
    expect(await probePreviewReady("", undefined, okFetch as unknown as typeof fetch)).toBe(false);
  });

  it("probePreviewReady falls back to GET when HEAD returns 501 or 405", async () => {
    for (const status of [501, 405]) {
      const fallbackFetch = vi.fn(async (_url: string, init?: RequestInit) => {
        if (init?.method === "HEAD") {
          return new Response("Not Implemented", { status });
        }
        return new Response("<!doctype html><html><title>Ticket</title></html>", {
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8" },
        });
      });
      const ok = await probePreviewReady(
        "bde07e371fa7",
        undefined,
        fallbackFetch as unknown as typeof fetch,
        "/sandbox-preview/bde07e371fa7/",
      );
      expect(ok).toBe(true);
      expect(fallbackFetch).toHaveBeenNthCalledWith(1, "/sandbox-preview/bde07e371fa7/", {
        method: "HEAD",
        cache: "no-store",
        signal: undefined,
      });
      expect(fallbackFetch).toHaveBeenNthCalledWith(2, "/sandbox-preview/bde07e371fa7/", {
        method: "GET",
        cache: "no-store",
        signal: undefined,
      });
    }
  });

  it("resolveSandboxPreviewState suppresses stopped/unreachable cards while building", () => {
    const base = {
      effectiveChannel: "sandbox" as const,
      isDynamic: true,
      hasIndex: false,
      showFrame: false,
      iframeLoaded: false,
      loading: false,
      probing: false,
      runActive: true,
      sandboxStatus: "running",
      sandboxActionBusy: null,
      previewPreference: "auto" as const,
      userManuallyStopped: false,
    };

    // During build, never show "Retry Connection" or "Start Sandbox"
    expect(resolveSandboxPreviewState(base)).toBe("loading");
    expect(
      resolveSandboxPreviewState({
        ...base,
        effectiveChannel: "sandbox-stopped",
        sandboxStatus: "stopped",
      }),
    ).toBe("loading");
    // Already-working preview stays visible during follow-up build
    expect(
      resolveSandboxPreviewState({
        ...base,
        showFrame: true,
        iframeLoaded: true,
      }),
    ).toBe("frame");

    // After build finishes, dynamic auto-start handoff stays in loading (no manual start flash)
    expect(
      resolveSandboxPreviewState({
        ...base,
        runActive: false,
        effectiveChannel: "sandbox-stopped",
        sandboxStatus: "stopped",
        userManuallyStopped: false,
      }),
    ).toBe("loading");

    // Only manual stop or error shows the stopped/start button card
    expect(
      resolveSandboxPreviewState({
        ...base,
        runActive: false,
        effectiveChannel: "sandbox-stopped",
        sandboxStatus: "stopped",
        userManuallyStopped: true,
      }),
    ).toBe("stopped");
    expect(
      resolveSandboxPreviewState({
        ...base,
        runActive: false,
        effectiveChannel: "sandbox-stopped",
        sandboxStatus: "error",
      }),
    ).toBe("stopped");

    // Restarting never flashes unreachable
    expect(
      resolveSandboxPreviewState({
        ...base,
        runActive: false,
        effectiveChannel: "sandbox",
        sandboxActionBusy: "restart",
      }),
    ).toBe("loading");

    // Genuinely idle running sandbox with failed probe shows unreachable
    expect(
      resolveSandboxPreviewState({
        ...base,
        runActive: false,
        effectiveChannel: "sandbox",
        sandboxStatus: "running",
        sandboxActionBusy: null,
      }),
    ).toBe("unreachable");
  });
});
