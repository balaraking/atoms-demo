import { describe, expect, it } from "vitest";

import {
  MAX_AUTO_FIX_ATTEMPTS,
  buildAutoFixMessage,
  buildSandboxUnreachableError,
  evaluateAutoFixDecision,
  summarizeAutoFixReason,
} from "./autoFixState";
import type { PreviewError } from "./types";

const BLANK_ERR: PreviewError = {
  kind: "blank-screen",
  message: "页面加载后仍为空白，脚本或入口资源加载失败（app.js）。",
  file: "app.js",
  line: 0,
};

const RUNTIME_ERR: PreviewError = {
  kind: "runtime",
  message: "Uncaught ReferenceError: foo is not defined",
  file: "main.js",
  line: 12,
};

describe("evaluateAutoFixDecision", () => {
  const base = {
    armed: true,
    runActive: false,
    loading: false,
    stopping: false,
    sandboxBusy: false,
    userStopped: false,
    gatewayReady: true,
    attemptsUsed: 0,
    errors: [BLANK_ERR],
  };

  it("构建完成后检测到白屏或报错且网关可用时立即返回 trigger", () => {
    expect(evaluateAutoFixDecision(base)).toBe("trigger");
    expect(evaluateAutoFixDecision({ ...base, attemptsUsed: 1 })).toBe("trigger");
  });

  it("达到最大自动修复次数上限后返回 exhausted，避免死循环", () => {
    expect(evaluateAutoFixDecision({ ...base, attemptsUsed: MAX_AUTO_FIX_ATTEMPTS })).toBe("exhausted");
    expect(evaluateAutoFixDecision({ ...base, attemptsUsed: 5 })).toBe("exhausted");
  });

  it("运行中、加载中、停止中或沙箱启动中一律等待", () => {
    expect(evaluateAutoFixDecision({ ...base, runActive: true })).toBe("wait");
    expect(evaluateAutoFixDecision({ ...base, loading: true })).toBe("wait");
    expect(evaluateAutoFixDecision({ ...base, stopping: true })).toBe("wait");
    expect(evaluateAutoFixDecision({ ...base, sandboxBusy: true })).toBe("wait");
  });

  it("未武装、无错误或用户手动停止后不自动触发", () => {
    expect(evaluateAutoFixDecision({ ...base, armed: false })).toBe("wait");
    expect(evaluateAutoFixDecision({ ...base, userStopped: true })).toBe("wait");
    expect(evaluateAutoFixDecision({ ...base, errors: [] })).toBe("wait");
  });

  it("未配置服务端或 BYOK 网关时返回 no-gateway，不发起注定失败的请求", () => {
    expect(evaluateAutoFixDecision({ ...base, gatewayReady: false })).toBe("no-gateway");
  });
});

describe("summarizeAutoFixReason & buildAutoFixMessage", () => {
  it("优先展示 blank-screen 摘要，其次 resource，再其次 runtime", () => {
    expect(summarizeAutoFixReason([RUNTIME_ERR, BLANK_ERR])).toBe(BLANK_ERR.message);
    expect(
      summarizeAutoFixReason([
        RUNTIME_ERR,
        { kind: "resource", message: "script 加载失败：missing.js", file: "missing.js", line: 0 },
      ]),
    ).toBe("script 加载失败：missing.js");
    expect(summarizeAutoFixReason([RUNTIME_ERR])).toBe(RUNTIME_ERR.message);
    expect(summarizeAutoFixReason([])).toBe("");
  });

  it("自动修复提示包含轮次与 sandbox_verify 要求，手动修复保持原口径", () => {
    const manual = buildAutoFixMessage([RUNTIME_ERR]);
    expect(manual).toContain("运行时错误");
    expect(manual).not.toContain("已自动触发");

    const autoBlank = buildAutoFixMessage([BLANK_ERR], { auto: true, attempt: 1, maxAttempts: 2 });
    expect(autoBlank).toContain("白屏");
    expect(autoBlank).toContain("第 1/2 次");
    expect(autoBlank).toContain("sandbox_verify");

    const autoRuntime = buildAutoFixMessage([RUNTIME_ERR], { auto: true, attempt: 2, maxAttempts: 2 });
    expect(autoRuntime).toContain("第 2/2 次");
    expect(autoRuntime).toContain("sandbox_verify");
  });

  it("沙箱启动失败或预览不可达时合成带日志尾部的 blank-screen 错误", () => {
    const err = buildSandboxUnreachableError({
      sandboxStatus: "error",
      recentLogs: ["Starting server...", "ModuleNotFoundError: No module named 'flask'"],
    });
    expect(err.kind).toBe("blank-screen");
    expect(err.file).toBe("sandbox");
    expect(err.message).toContain("启动失败");
    expect(err.message).toContain("ModuleNotFoundError");
  });
});
