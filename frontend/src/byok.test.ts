import { afterEach, describe, expect, it, vi } from "vitest";

import { buildAutofixBody, readByok } from "./byok";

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
