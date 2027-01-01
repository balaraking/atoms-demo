import { buildAutoFixMessage } from "./autoFixState";
import type { Mode, PreviewError } from "./types";

const BYOK_KEY = "atoms:byok";

export interface ByokConfig {
  base_url: string;
  token: string;
  model?: string | null;
}

export interface ByokDraft {
  base_url: string;
  token: string;
  model?: string;
}

export interface ByokValidationResult {
  valid: boolean;
  error: string;
  normalized?: ByokConfig;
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

/** 校验用户填写的 API Base URL 与 Key */
export function validateByokDraft(draft: ByokDraft): ByokValidationResult {
  const base_url = draft.base_url.trim();
  const token = draft.token.trim();
  const model = (draft.model ?? "").trim();

  if (!base_url) {
    return { valid: false, error: "请输入 API Base URL（例如 https://api.anthropic.com）" };
  }
  if (!/^https?:\/\/.+/i.test(base_url)) {
    return { valid: false, error: "API Base URL 必须以 http:// 或 https:// 开头" };
  }
  try {
    new URL(base_url);
  } catch {
    return { valid: false, error: "API Base URL 格式无效，请检查地址是否完整" };
  }
  if (!token) {
    return { valid: false, error: "请输入 API Key / Token" };
  }

  return {
    valid: true,
    error: "",
    normalized: {
      base_url: base_url.replace(/\/+$/, ""),
      token,
      model: model || null,
    },
  };
}

/** 保存 BYOK 配置到当前浏览器 sessionStorage（与原有存储策略完全一致） */
export function saveByok(config: ByokConfig): void {
  try {
    sessionStorage.setItem(
      BYOK_KEY,
      JSON.stringify({
        base_url: config.base_url.trim(),
        token: config.token.trim(),
        model: config.model?.trim() || null,
      }),
    );
  } catch {
    /* ignore */
  }
}

/** 清除 sessionStorage 中保存的 BYOK 配置 */
export function clearByok(): void {
  try {
    sessionStorage.removeItem(BYOK_KEY);
  } catch {
    /* ignore */
  }
}

/** 提取用于界面展示的主机名 */
export function extractApiHost(baseUrl: string): string {
  try {
    return new URL(baseUrl).host;
  } catch {
    return baseUrl.replace(/^https?:\/\//i, "").split("/")[0] || baseUrl;
  }
}

/** 脱敏展示 API Key */
export function maskApiKey(token: string): string {
  const t = token.trim();
  if (t.length <= 8) return "••••••••";
  return `${t.slice(0, 4)}••••${t.slice(-4)}`;
}

export interface ChatBody {
  message: string;
  mode: Mode;
  model: string | null;
  bugfix?: boolean;
  error_context?: { errors: PreviewError[] };
  byok?: ByokConfig;
}

/** Auto-Fix 请求体：与普通发送同构，且必须携带 BYOK（评审 I5）。 */
export function buildAutofixBody(
  mode: Mode,
  model: string | null,
  errors: PreviewError[],
  byok: ByokConfig | undefined,
  opts?: { auto?: boolean; attempt?: number; maxAttempts?: number },
): ChatBody {
  const body: ChatBody = {
    message: buildAutoFixMessage(errors, opts),
    mode,
    model,
    bugfix: true,
    error_context: { errors },
  };
  if (byok) body.byok = byok;
  return body;
}
