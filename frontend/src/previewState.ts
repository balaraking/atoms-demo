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

export async function probePreviewReady(
  pid: string,
  signal?: AbortSignal,
  fetchImpl: typeof fetch = fetch,
  baseUrl?: string,
): Promise<boolean> {
  if (!pid) return false;
  const target = baseUrl || `/preview/${pid}/`;
  try {
    const res = await fetchImpl(target, {
      method: "HEAD",
      cache: "no-store",
      signal,
    });
    return isPreviewResponseReady(res);
  } catch {
    return false;
  }
}
