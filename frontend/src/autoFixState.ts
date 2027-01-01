import type { PreviewError } from "./types";

export const MAX_AUTO_FIX_ATTEMPTS = 2;
export const AUTO_FIX_DEBOUNCE_MS = 600;

export type AutoFixStatus = "idle" | "scheduled" | "fixing" | "exhausted";
export type AutoFixDecision = "trigger" | "exhausted" | "no-gateway" | "wait";

export interface AutoFixEligibilityInput {
  armed: boolean;
  runActive: boolean;
  loading: boolean;
  stopping: boolean;
  sandboxBusy: boolean;
  userStopped: boolean;
  gatewayReady: boolean;
  attemptsUsed: number;
  maxAttempts?: number;
  errors: readonly PreviewError[];
}

/**
 * 判断检测到预览白屏/报错后是否应自动触发 Alex 修复：
 * - 仅在刚完成一轮构建/修复（armed）、当前空闲、未被用户手动停止时生效
 * - 最多自动重试 MAX_AUTO_FIX_ATTEMPTS 次，防止死循环与 Token 失控
 * - 若服务端与 BYOK 均未配置网关密钥，则不发起注定失败的请求
 */
export function evaluateAutoFixDecision(input: AutoFixEligibilityInput): AutoFixDecision {
  if (input.errors.length === 0) return "wait";
  if (input.runActive || input.loading || input.stopping || input.sandboxBusy) return "wait";
  if (!input.armed || input.userStopped) return "wait";
  if (!input.gatewayReady) return "no-gateway";
  const limit = input.maxAttempts ?? MAX_AUTO_FIX_ATTEMPTS;
  if (input.attemptsUsed >= limit) return "exhausted";
  return "trigger";
}

/** 从错误列表中挑选最能概括当前预览异常的摘要文本 */
export function summarizeAutoFixReason(errors: readonly PreviewError[]): string {
  if (errors.length === 0) return "";
  const blank = errors.find((e) => e.kind === "blank-screen");
  if (blank?.message) return blank.message;
  const resource = errors.find((e) => e.kind === "resource");
  if (resource?.message) return resource.message;
  return errors[0]?.message || "预览页面出现异常";
}

/** 构造自动/手动修复时发送给 Alex 的提示消息 */
export function buildAutoFixMessage(
  errors: readonly PreviewError[],
  opts?: { auto?: boolean; attempt?: number; maxAttempts?: number },
): string {
  if (!opts?.auto) {
    return "请修复预览中报告的运行时错误（见错误上下文），做最小改动。";
  }
  const attempt = Math.max(1, opts.attempt ?? 1);
  const maxAttempts = Math.max(attempt, opts.maxAttempts ?? MAX_AUTO_FIX_ATTEMPTS);
  const hasBlank = errors.some((e) => e.kind === "blank-screen");
  if (hasBlank) {
    return `预览检测发现页面白屏或未正常显示，已自动触发第 ${attempt}/${maxAttempts} 次修复。请排查报错、资源路径或后端启动问题并做最小改动修复，完成后调用 sandbox_verify 验证。`;
  }
  return `预览检测发现运行时或资源加载报错，已自动触发第 ${attempt}/${maxAttempts} 次修复。请结合错误上下文做最小改动修复，完成后调用 sandbox_verify 验证。`;
}

/** 沙箱启动失败或首页不可访问时，合成可交给 Alex 自动修复的诊断错误 */
export function buildSandboxUnreachableError(opts: {
  sandboxStatus?: string | null;
  recentLogs?: readonly string[];
}): PreviewError {
  const tail = (opts.recentLogs ?? [])
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(-3)
    .join(" | ")
    .slice(0, 260);

  const base =
    opts.sandboxStatus === "error"
      ? "沙箱后端服务启动失败，导致预览页面无法正常显示。"
      : "沙箱已启动但首页预览无法访问，请检查后端监听端口、HOST 与首页路由。";

  return {
    kind: "blank-screen",
    message: tail ? `${base} 最近日志：${tail}` : base,
    file: "sandbox",
    line: 0,
  };
}
