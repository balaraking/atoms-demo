import { afterEach, describe, expect, it, vi } from "vitest";

import {
  buildAutofixBody,
  clearByok,
  extractApiHost,
  maskApiKey,
  readByok,
  saveByok,
  validateByokDraft,
} from "./byok";

function stubStorage(store: Record<string, string>) {
  vi.stubGlobal("sessionStorage", {
    getItem: (k: string) => (k in store ? store[k] : null),
    setItem: (k: string, v: string) => {
      store[k] = v;
    },
    removeItem: (k: string) => {
      delete store[k];
    },
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("readByok", () => {
  it("I5: 没有配置 / 坏 JSON / 空字段时返回 undefined", () => {
    stubStorage({});
    expect(readByok()).toBeUndefined();
    stubStorage({ "atoms:byok": "not-json" });
    expect(readByok()).toBeUndefined();
    stubStorage({ "atoms:byok": JSON.stringify({ base_url: "", token: "k" }) });
    expect(readByok()).toBeUndefined();
    stubStorage({ "atoms:byok": JSON.stringify({ base_url: "https://g", token: "  " }) });
    expect(readByok()).toBeUndefined();
  });

  it("I5: 有效配置返回对象", () => {
    stubStorage({
      "atoms:byok": JSON.stringify({ base_url: "https://g", token: "k", model: "m" }),
    });
    expect(readByok()).toEqual({ base_url: "https://g", token: "k", model: "m" });
  });

  it("saveByok 与 clearByok 仅读写 sessionStorage", () => {
    const store: Record<string, string> = {};
    stubStorage(store);
    saveByok({ base_url: "https://api.anthropic.com", token: "sk-ant-12345678", model: "claude-sonnet" });
    expect(readByok()).toEqual({
      base_url: "https://api.anthropic.com",
      token: "sk-ant-12345678",
      model: "claude-sonnet",
    });
    clearByok();
    expect(readByok()).toBeUndefined();
  });
});

describe("validateByokDraft & helpers", () => {
  it("校验空地址、非法协议与空 Key", () => {
    expect(validateByokDraft({ base_url: "", token: "sk-1" }).valid).toBe(false);
    expect(validateByokDraft({ base_url: "api.anthropic.com", token: "sk-1" }).valid).toBe(false);
    expect(validateByokDraft({ base_url: "https://api.anthropic.com", token: "   " }).valid).toBe(false);
  });

  it("校验合法草稿并去除尾部斜杠", () => {
    const res = validateByokDraft({
      base_url: "  https://gateway.example.com/v1/  ",
      token: " sk-test-123456 ",
      model: " claude-3-7 ",
    });
    expect(res.valid).toBe(true);
    expect(res.normalized).toEqual({
      base_url: "https://gateway.example.com/v1",
      token: "sk-test-123456",
      model: "claude-3-7",
    });
  });

  it("提取主机名与脱敏密钥", () => {
    expect(extractApiHost("https://api.anthropic.com/v1")).toBe("api.anthropic.com");
    expect(maskApiKey("sk-ant-12345678")).toBe("sk-a••••5678");
    expect(maskApiKey("short")).toBe("••••••••");
  });
});

describe("buildAutofixBody", () => {
  const errors = [{ message: "x is not defined", file: "src/app.js", line: 3 }];

  it("I5: Auto-Fix 请求携带 BYOK（配置了就有）", () => {
    const body = buildAutofixBody("engineer", "m1", errors, { base_url: "https://g", token: "k" });
    expect(body).toMatchObject({
      mode: "engineer",
      model: "m1",
      bugfix: true,
      error_context: { errors },
      byok: { base_url: "https://g", token: "k" },
    });
    expect(typeof body.message).toBe("string");
  });

  it("I5: 未配置 BYOK 时不带 byok 字段", () => {
    const body = buildAutofixBody("team", null, errors, undefined);
    expect(body.byok).toBeUndefined();
    expect(body.bugfix).toBe(true);
  });
});
