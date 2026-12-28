import { describe, expect, it } from "vitest";

import {
  PREVIEW_STORAGE_MAX_KEYS,
  PREVIEW_STORAGE_SOURCE,
  applyStorageMessage,
  isSafeStorageKey,
  pickNewerSnapshot,
  sanitizeStorageData,
} from "./previewStorage";

describe("previewStorage", () => {
  it("validates safe keys and rejects prototype keys", () => {
    expect(isSafeStorageKey("tasks")).toBe(true);
    expect(isSafeStorageKey("preset-2048-game:best")).toBe(true);
    expect(isSafeStorageKey("")).toBe(false);
    expect(isSafeStorageKey("__proto__")).toBe(false);
    expect(isSafeStorageKey("constructor")).toBe(false);
    expect(isSafeStorageKey("prototype")).toBe(false);
    expect(isSafeStorageKey("a".repeat(257))).toBe(false);
  });

  it("applies set, remove, and clear messages safely", () => {
    let state: Record<string, string> = {};
    const s1 = applyStorageMessage(state, {
      source: PREVIEW_STORAGE_SOURCE,
      op: "set",
      key: "tasks",
      value: '[{"title":"买牛奶"}]',
    });
    expect(s1.changed).toBe(true);
    expect(s1.next.tasks).toBe('[{"title":"买牛奶"}]');

    const ignored = applyStorageMessage(s1.next, {
      source: "other-source",
      op: "set",
      key: "tasks",
      value: "hack",
    });
    expect(ignored.changed).toBe(false);

    const protoIgnored = applyStorageMessage(s1.next, {
      source: PREVIEW_STORAGE_SOURCE,
      op: "set",
      key: "__proto__",
      value: "bad",
    });
    expect(protoIgnored.changed).toBe(false);

    const s2 = applyStorageMessage(s1.next, {
      source: PREVIEW_STORAGE_SOURCE,
      op: "remove",
      key: "tasks",
    });
    expect(s2.changed).toBe(true);
    expect(s2.next.tasks).toBeUndefined();

    const s3 = applyStorageMessage({ a: "1", b: "2" }, {
      source: PREVIEW_STORAGE_SOURCE,
      op: "clear",
    });
    expect(s3.changed).toBe(true);
    expect(Object.keys(s3.next)).toHaveLength(0);
  });

  it("sanitizes storage payloads and enforces key limit", () => {
    const raw: Record<string, unknown> = { ok: "yes", num: 123 };
    for (let i = 0; i < PREVIEW_STORAGE_MAX_KEYS + 10; i++) {
      raw[`k${i}`] = String(i);
    }
    const clean = sanitizeStorageData(raw);
    expect(clean.ok).toBe("yes");
    expect("num" in clean).toBe(false);
    expect(Object.keys(clean).length).toBeLessThanOrEqual(PREVIEW_STORAGE_MAX_KEYS);
  });

  it("picks the newer snapshot between local backup and server", () => {
    const localNewer = pickNewerSnapshot(
      { data: { a: "local" }, updated_at: 200 },
      { data: { a: "remote" }, updated_at: 100 },
    );
    expect(localNewer.chosen.data.a).toBe("local");
    expect(localNewer.needsPush).toBe(true);

    const remoteNewer = pickNewerSnapshot(
      { data: { a: "local" }, updated_at: 100 },
      { data: { a: "remote" }, updated_at: 200 },
    );
    expect(remoteNewer.chosen.data.a).toBe("remote");
    expect(remoteNewer.needsPush).toBe(false);

    const localOnly = pickNewerSnapshot(
      { data: { a: "local" }, updated_at: 50 },
      { data: {}, updated_at: 0 },
    );
    expect(localOnly.chosen.data.a).toBe("local");
    expect(localOnly.needsPush).toBe(true);
  });
});
