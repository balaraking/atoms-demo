import type { PreviewModePreference, SandboxDriverName, SandboxLifecycleStatus } from "./types";

export type EffectivePreviewChannel = "static" | "sandbox" | "sandbox-stopped";

export function resolveEffectivePreviewMode(opts: {
  preference: PreviewModePreference;
  sandboxStatus: SandboxLifecycleStatus | null | undefined;
  sandboxPreviewReady: boolean;
  isDynamicProject?: boolean;
}): EffectivePreviewChannel {
  const runningReady = opts.sandboxStatus === "running" && opts.sandboxPreviewReady;
  if (opts.preference === "static") {
    return "static";
  }
  if (opts.preference === "sandbox") {
    return runningReady ? "sandbox" : "sandbox-stopped";
  }
  // auto 模式：沙箱就绪走反代；检测到后端/动态项目时等待沙箱而非误走静态；纯静态项目走零延迟静态
  if (runningReady) return "sandbox";
  return opts.isDynamicProject ? "sandbox-stopped" : "static";
}

export function buildPreviewBaseUrl(pid: string, channel: "static" | "sandbox"): string {
  const encoded = encodeURIComponent(pid);
  return channel === "sandbox" ? `/sandbox-preview/${encoded}/` : `/preview/${encoded}/`;
}

export function formatDriverLabel(driver: SandboxDriverName | undefined): string {
  return driver === "docker" ? "Docker 容器" : "受限子进程";
}

export function formatStatusLabel(status: SandboxLifecycleStatus | undefined): string {
  switch (status) {
    case "running":
      return "沙箱运行中";
    case "starting":
      return "正在启动";
    case "stopping":
      return "正在停止";
    case "error":
      return "沙箱异常";
    default:
      return "沙箱未启动";
  }
}

export function formatIdleRemaining(sec: number | null | undefined): string {
  if (sec == null || !Number.isFinite(sec)) return "";
  const clamped = Math.max(0, Math.floor(sec));
  if (clamped === 0) return "即将休眠";
  const mins = Math.floor(clamped / 60);
  const rem = clamped % 60;
  if (mins === 0) return `${rem}s 后休眠`;
  return `${mins}m ${String(rem).padStart(2, "0")}s 后休眠`;
}

export function formatLogTime(iso: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(11, 19) || "";
  return d.toTimeString().slice(0, 8);
}

export function pushCommandHistory(history: string[], command: string, limit = 50): string[] {
  const clean = command.trim();
  if (!clean) return history;
  const deduped = history.filter((item) => item !== clean);
  deduped.push(clean);
  return deduped.length > limit ? deduped.slice(deduped.length - limit) : deduped;
}

const DYNAMIC_RUNTIME_ENTRIES = new Set([
  "package.json",
  "backend/package.json",
  "requirements.txt",
  "backend/requirements.txt",
  "pyproject.toml",
  "server.py",
  "app.py",
  "main.py",
  "server.mjs",
  "server.js",
  "app.mjs",
  "app.js",
  "backend/server.py",
  "backend/app.py",
  "backend/main.py",
  "backend/server.mjs",
  "backend/server.js",
]);

function normalizeWorkspacePath(raw: string): string {
  return String(raw || "")
    .trim()
    .replace(/\\/g, "/")
    .replace(/^\.\//, "")
    .replace(/^\/+/, "")
    .toLowerCase();
}

/**
 * 判断项目是否包含后端入口或工程化构建配置（需要独立执行沙箱）；
 * 纯静态 HTML/CSS/JS 前端项目返回 false，保持零延迟静态预览静默不启动。
 */
export function isDynamicProjectFiles(files: readonly string[]): boolean {
  for (const file of files) {
    if (DYNAMIC_RUNTIME_ENTRIES.has(normalizeWorkspacePath(file))) {
      return true;
    }
  }
  return false;
}

export type SandboxAutoTrigger = "load" | "build-finished" | "workspace-changed";
export type SandboxAutoAction = "start" | "restart" | "none";

export function resolveSandboxAutoAction(opts: {
  files: readonly string[];
  sandboxStatus: SandboxLifecycleStatus | null | undefined;
  sandboxLoading: boolean;
  previewPreference: PreviewModePreference;
  runActive: boolean;
  actionBusy: "start" | "restart" | "stop" | null;
  userManuallyStopped: boolean;
  trigger: SandboxAutoTrigger;
}): SandboxAutoAction {
  if (!isDynamicProjectFiles(opts.files)) {
    return "none";
  }
  if (opts.runActive || opts.actionBusy !== null || opts.previewPreference === "static") {
    return "none";
  }
  if (opts.sandboxStatus === "starting" || opts.sandboxStatus === "stopping") {
    return "none";
  }
  if (opts.trigger === "build-finished" || opts.trigger === "workspace-changed") {
    if (opts.sandboxStatus === "running") {
      return "restart";
    }
    return "start";
  }
  // trigger === "load"
  if (opts.sandboxLoading || opts.userManuallyStopped) {
    return "none";
  }
  return opts.sandboxStatus === "stopped" ? "start" : "none";
}

/**
 * 控制台（终端）页签仅在沙箱已启动/启动中/异常、为动态后端项目、或已有沙箱日志时显示，
 * 纯静态前端项目保持界面清爽不显示多余控制台入口。
 */
export function shouldShowSandboxConsoleTab(opts: {
  sandboxStatus: SandboxLifecycleStatus | null | undefined;
  isDynamicProject: boolean;
  hasLogs: boolean;
  currentlyViewing?: boolean;
}): boolean {
  if (opts.currentlyViewing) return true;
  if (opts.isDynamicProject || opts.hasLogs) return true;
  return (
    opts.sandboxStatus === "starting" ||
    opts.sandboxStatus === "running" ||
    opts.sandboxStatus === "stopping" ||
    opts.sandboxStatus === "error"
  );
}
