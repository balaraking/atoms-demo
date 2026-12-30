import { normalizeWorkspacePath } from "./stores/agui";

export function hasIndexHtml(files: readonly string[] | null | undefined): boolean {
  if (!Array.isArray(files)) return false;
  return files.some((file) => normalizeWorkspacePath(file) === "index.html");
}

export function resolvePreviewPlaceholder(state: {
  loading?: boolean;
  runActive: boolean;
  kind?: "app" | "slides";
}): string {
  if (state.loading) return "";
  if (state.kind === "slides") {
    return state.runActive ? "正在生成幻灯片…" : "在左侧输入需求，开始生成幻灯片";
  }
  return state.runActive ? "正在生成应用…" : "在左侧输入需求，开始构建应用";
}

export function shouldShowPreviewFrame(state: {
  hasIndex: boolean;
  probeOk: boolean;
}): boolean {
  return state.hasIndex && state.probeOk;
}

export function isPreviewResponseReady(res: Pick<Response, "ok" | "headers">): boolean {
  if (!res.ok) return false;
  const contentType = res.headers.get("content-type")?.toLowerCase() ?? "";
  if (!contentType) return true;
  return contentType.includes("text/html");
}

export const PREVIEW_META_SOURCE = "atoms-preview-meta";

export interface PreviewPageMeta {
  title: string;
  path: string;
  hash: string;
}

export function resolvePreviewPageLabel(input: {
  title?: string | null;
  path?: string | null;
  hash?: string | null;
  projectTitle?: string | null;
}): string {
  const title = (input.title ?? "").trim();
  if (title) return title;

  const hash = (input.hash ?? "").trim().replace(/^#\/?/, "").split("?")[0] ?? "";
  if (hash) {
    const hashSeg = hash.split("/").filter(Boolean).pop();
    if (hashSeg) return hashSeg;
  }

  const rawPath = (input.path ?? "").trim().split("?")[0] ?? "";
  const stripped = rawPath
    .replace(/^\/(?:sandbox-preview|preview)\/[^/]+/, "")
    .replace(/^\/+|\/+$/g, "");
  if (stripped && stripped !== "index.html") {
    return stripped.split("/").filter(Boolean).pop() ?? stripped;
  }

  const projectTitle = (input.projectTitle ?? "").trim();
  if (projectTitle && projectTitle !== "加载中…") return projectTitle;

  return "首页";
}

export async function probePreviewReady(
  pid: string,
  signal?: AbortSignal,
  fetchImpl: typeof fetch = fetch,
  baseUrl?: string,
): Promise<boolean> {
  if (!pid) return false;
  const target = baseUrl || `/preview/${pid}/`;
  try {
    let res = await fetchImpl(target, {
      method: "HEAD",
      cache: "no-store",
      signal,
    });
    if (res.status === 405 || res.status === 501) {
      res = await fetchImpl(target, {
        method: "GET",
        cache: "no-store",
        signal,
      });
    }
    return isPreviewResponseReady(res);
  } catch {
    return false;
  }
}

export type SandboxPreviewOverlayState =
  | "frame"
  | "loading"
  | "stopped"
  | "unreachable"
  | "empty";

export function resolveSandboxPreviewState(opts: {
  effectiveChannel: "static" | "sandbox" | "sandbox-stopped";
  isDynamic: boolean;
  hasIndex: boolean;
  showFrame: boolean;
  iframeLoaded: boolean;
  loading: boolean;
  probing: boolean;
  runActive: boolean;
  sandboxStatus: string | null | undefined;
  sandboxActionBusy: "start" | "restart" | "stop" | null;
  previewPreference: "auto" | "static" | "sandbox";
  userManuallyStopped?: boolean;
}): SandboxPreviewOverlayState {
  if (opts.loading) return "loading";

  const isActionBooting =
    opts.sandboxActionBusy === "start" ||
    opts.sandboxActionBusy === "restart" ||
    opts.sandboxStatus === "starting";

  // Actively building: keep a working frame if already visible; otherwise always show
  // a calm building/loading state — never flash "Start Sandbox" or "Retry Connection".
  if (opts.runActive) {
    if (opts.showFrame) return opts.iframeLoaded ? "frame" : "loading";
    if (opts.effectiveChannel === "sandbox" || opts.effectiveChannel === "sandbox-stopped") {
      return "loading";
    }
    return opts.probing ? "loading" : "empty";
  }

  if (opts.effectiveChannel === "sandbox-stopped") {
    const waitingAutoStart =
      opts.isDynamic &&
      opts.previewPreference === "auto" &&
      !opts.userManuallyStopped &&
      opts.sandboxStatus !== "error" &&
      opts.sandboxStatus !== "stopping";
    if (isActionBooting || waitingAutoStart || (opts.isDynamic && opts.sandboxStatus === null)) {
      return "loading";
    }
    return "stopped";
  }

  if (opts.effectiveChannel === "sandbox") {
    if (isActionBooting || opts.probing) return "loading";
    if (opts.showFrame) return opts.iframeLoaded ? "frame" : "loading";
    return "unreachable";
  }

  // static channel
  if (opts.probing) return "loading";
  if (opts.showFrame) return opts.iframeLoaded ? "frame" : "loading";
  return "empty";
}
