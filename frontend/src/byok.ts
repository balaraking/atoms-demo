import type { PreviewError } from "./types";

const BYOK_KEY = "atoms:byok";

export interface ByokConfig {
  base_url: string;
  token: string;
  model?: string | null;
}

/** 读取浏览器里保存的 BYOK（只存 sessionStorage；空/坏数据一律视为未配置）。 */
export function readByok(): ByokConfig | undefined {
  try {
    const raw = sessionStorage.getItem(BYOK_KEY);
    if (!raw) return undefined;
    const v = JSON.parse(raw);
    const base_url = typeof v?.base_url === "string" ? v.base_url.trim() : "";
    const token = typeof v?.token === "string" ? v.token.trim() : "";
    if (!base_url || !token) return undefined;
    return {
      base_url,
      token,
      model: typeof v?.model === "string" && v.model.trim() ? v.model.trim() : null,
    };
  } catch {
    return undefined;
  }
}

export interface ChatBody {
  message: string;
  mode: "engineer" | "team";
  model: string | null;
  bugfix?: boolean;
  error_context?: { errors: PreviewError[] };
  byok?: ByokConfig;
}

/** Auto-Fix 请求体：与普通发送同构，且必须携带 BYOK（评审 I5）。 */
export function buildAutofixBody(
  mode: "engineer" | "team",
  model: string | null,
  errors: PreviewError[],
  byok: ByokConfig | undefined,
): ChatBody {
  const body: ChatBody = {
    message: "请修复预览中报告的运行时错误（见错误上下文），做最小改动。",
    mode,
    model,
    bugfix: true,
    error_context: { errors },
  };
  if (byok) body.byok = byok;
  return body;
}
