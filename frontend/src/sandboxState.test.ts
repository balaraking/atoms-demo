import { describe, expect, it } from "vitest";

import {
  buildPreviewBaseUrl,
  formatDriverLabel,
  formatIdleRemaining,
  formatStatusLabel,
  isDynamicProjectFiles,
  pushCommandHistory,
  resolveEffectivePreviewMode,
  resolveSandboxAutoAction,
  shouldShowSandboxConsoleTab,
} from "./sandboxState";

describe("sandboxState", () => {
  it("switches preview channel automatically when sandbox becomes ready", () => {
    expect(
      resolveEffectivePreviewMode({
        preference: "auto",
        sandboxStatus: "stopped",
        sandboxPreviewReady: false,
      }),
    ).toBe("static");

    expect(
      resolveEffectivePreviewMode({
        preference: "auto",
        sandboxStatus: "running",
        sandboxPreviewReady: true,
      }),
    ).toBe("sandbox");

    expect(
      resolveEffectivePreviewMode({
        preference: "static",
        sandboxStatus: "running",
        sandboxPreviewReady: true,
      }),
    ).toBe("static");

    expect(
      resolveEffectivePreviewMode({
        preference: "sandbox",
        sandboxStatus: "stopped",
        sandboxPreviewReady: false,
      }),
    ).toBe("sandbox-stopped");

    expect(
      resolveEffectivePreviewMode({
        preference: "auto",
        sandboxStatus: "starting",
        sandboxPreviewReady: false,
        isDynamicProject: true,
      }),
    ).toBe("sandbox-stopped");
  });

  it("builds static and sandbox preview base URLs", () => {
    expect(buildPreviewBaseUrl("demo-1", "static")).toBe("/preview/demo-1/");
    expect(buildPreviewBaseUrl("demo-1", "sandbox")).toBe("/sandbox-preview/demo-1/");
  });

  it("formats driver, status, and idle remaining labels cleanly", () => {
    expect(formatDriverLabel("docker")).toBe("Docker 容器");
    expect(formatDriverLabel("subprocess")).toBe("受限子进程");
    expect(formatStatusLabel("running")).toBe("沙箱运行中");
    expect(formatStatusLabel("stopped")).toBe("沙箱未启动");
    expect(formatIdleRemaining(590)).toBe("9m 50s 后休眠");
    expect(formatIdleRemaining(45)).toBe("45s 后休眠");
    expect(formatIdleRemaining(0)).toBe("即将休眠");
    expect(formatIdleRemaining(null)).toBe("");
  });

  it("deduplicates and bounds command history", () => {
    let h: string[] = [];
    h = pushCommandHistory(h, "ls -la", 3);
    h = pushCommandHistory(h, "node -v", 3);
    h = pushCommandHistory(h, "ls -la", 3);
    expect(h).toEqual(["node -v", "ls -la"]);
    h = pushCommandHistory(h, "pwd", 3);
    h = pushCommandHistory(h, "echo hi", 3);
    expect(h).toEqual(["ls -la", "pwd", "echo hi"]);
  });

  it("distinguishes pure static frontend projects from dynamic backend/build projects", () => {
    expect(isDynamicProjectFiles(["index.html", "styles/main.css", "src/app.js", "README.md"])).toBe(false);
    expect(isDynamicProjectFiles(["index.html", "server.py", "src/app.js"])).toBe(true);
    expect(isDynamicProjectFiles(["./server.mjs", "index.html"])).toBe(true);
    expect(isDynamicProjectFiles(["package.json", "index.html"])).toBe(true);
    expect(isDynamicProjectFiles(["requirements.txt", "index.html"])).toBe(true);
    expect(isDynamicProjectFiles(["backend/server.py", "index.html"])).toBe(true);
  });

  it("auto-starts or restarts sandbox only for dynamic projects and respects static/manual-stop rules", () => {
    const staticFiles = ["index.html", "styles/main.css", "src/app.js"];
    const dynamicFiles = ["index.html", "server.py", "src/app.js"];

    // 纯静态项目始终保持静默不启动
    expect(
      resolveSandboxAutoAction({
        files: staticFiles,
        sandboxStatus: "stopped",
        sandboxLoading: false,
        previewPreference: "auto",
        runActive: false,
        actionBusy: null,
        userManuallyStopped: false,
        trigger: "build-finished",
      }),
    ).toBe("none");

    // 动态项目加载完成且未启动 -> 自动启动
    expect(
      resolveSandboxAutoAction({
        files: dynamicFiles,
        sandboxStatus: "stopped",
        sandboxLoading: false,
        previewPreference: "auto",
        runActive: false,
        actionBusy: null,
        userManuallyStopped: false,
        trigger: "load",
      }),
    ).toBe("start");

    // 用户手动停止后加载不强行重启
    expect(
      resolveSandboxAutoAction({
        files: dynamicFiles,
        sandboxStatus: "stopped",
        sandboxLoading: false,
        previewPreference: "auto",
        runActive: false,
        actionBusy: null,
        userManuallyStopped: true,
        trigger: "load",
      }),
    ).toBe("none");

    // 动态项目构建完成且沙箱已在运行 -> 自动平滑重启加载新代码
    expect(
      resolveSandboxAutoAction({
        files: dynamicFiles,
        sandboxStatus: "running",
        sandboxLoading: false,
        previewPreference: "auto",
        runActive: false,
        actionBusy: null,
        userManuallyStopped: false,
        trigger: "build-finished",
      }),
    ).toBe("restart");

    // Agent 运行中不提前启动，用户锁死静态模式时也不启动
    expect(
      resolveSandboxAutoAction({
        files: dynamicFiles,
        sandboxStatus: "stopped",
        sandboxLoading: false,
        previewPreference: "auto",
        runActive: true,
        actionBusy: null,
        userManuallyStopped: false,
        trigger: "build-finished",
      }),
    ).toBe("none");
    expect(
      resolveSandboxAutoAction({
        files: dynamicFiles,
        sandboxStatus: "stopped",
        sandboxLoading: false,
        previewPreference: "static",
        runActive: false,
        actionBusy: null,
        userManuallyStopped: false,
        trigger: "build-finished",
      }),
    ).toBe("none");
  });

  it("shows console tab only when sandbox is active, project is dynamic, or logs exist", () => {
    expect(
      shouldShowSandboxConsoleTab({
        sandboxStatus: "stopped",
        isDynamicProject: false,
        hasLogs: false,
      }),
    ).toBe(false);

    expect(
      shouldShowSandboxConsoleTab({
        sandboxStatus: "starting",
        isDynamicProject: false,
        hasLogs: false,
      }),
    ).toBe(true);

    expect(
      shouldShowSandboxConsoleTab({
        sandboxStatus: "running",
        isDynamicProject: false,
        hasLogs: false,
      }),
    ).toBe(true);

    expect(
      shouldShowSandboxConsoleTab({
        sandboxStatus: "error",
        isDynamicProject: false,
        hasLogs: false,
      }),
    ).toBe(true);

    expect(
      shouldShowSandboxConsoleTab({
        sandboxStatus: "stopped",
        isDynamicProject: true,
        hasLogs: false,
      }),
    ).toBe(true);

    expect(
      shouldShowSandboxConsoleTab({
        sandboxStatus: "stopped",
        isDynamicProject: false,
        hasLogs: true,
      }),
    ).toBe(true);
  });
});
