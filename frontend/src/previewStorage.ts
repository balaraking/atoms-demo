export const PREVIEW_STORAGE_SOURCE = "atoms-preview-storage";
export const PREVIEW_STORAGE_PREFIX = "atoms:preview-storage:";
export const PREVIEW_STORAGE_MAX_KEYS = 200;
export const PREVIEW_STORAGE_MAX_KEY_LEN = 256;
export const PREVIEW_STORAGE_MAX_BYTES = 512 * 1024;

const UNSAFE_KEYS = new Set(["__proto__", "constructor", "prototype"]);

export interface PreviewStorageSnapshot {
  data: Record<string, string>;
  updated_at: number;
}

export type PreviewStorageOpMessage =
  | { source: typeof PREVIEW_STORAGE_SOURCE; op: "set"; key: string; value: string }
  | { source: typeof PREVIEW_STORAGE_SOURCE; op: "remove"; key: string }
  | { source: typeof PREVIEW_STORAGE_SOURCE; op: "clear" };

export function previewStorageKey(pid: string): string {
  return `${PREVIEW_STORAGE_PREFIX}${pid}`;
}

export function isSafeStorageKey(key: unknown): key is string {
  return (
    typeof key === "string" &&
    key.length > 0 &&
    key.length <= PREVIEW_STORAGE_MAX_KEY_LEN &&
    !UNSAFE_KEYS.has(key)
  );
}

export function sanitizeStorageData(raw: unknown): Record<string, string> {
  const out: Record<string, string> = Object.create(null);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return out;
  }
  const entries = Object.entries(raw as Record<string, unknown>);
  let count = 0;
  for (const [k, v] of entries) {
    if (count >= PREVIEW_STORAGE_MAX_KEYS) break;
    if (!isSafeStorageKey(k) || typeof v !== "string") continue;
    out[k] = v;
    count++;
  }
  if (new TextEncoder().encode(JSON.stringify(out)).length > PREVIEW_STORAGE_MAX_BYTES) {
    return Object.create(null);
  }
  return out;
}

export function applyStorageMessage(
  current: Record<string, string>,
  rawMsg: unknown,
): { next: Record<string, string>; changed: boolean } {
  if (!rawMsg || typeof rawMsg !== "object") {
    return { next: current, changed: false };
  }
  const msg = rawMsg as Record<string, unknown>;
  if (msg.source !== PREVIEW_STORAGE_SOURCE) {
    return { next: current, changed: false };
  }

  if (msg.op === "clear") {
    if (Object.keys(current).length === 0) {
      return { next: current, changed: false };
    }
    return { next: Object.create(null), changed: true };
  }

  if (msg.op === "remove") {
    if (!isSafeStorageKey(msg.key)) {
      return { next: current, changed: false };
    }
    if (!Object.prototype.hasOwnProperty.call(current, msg.key)) {
      return { next: current, changed: false };
    }
    const next: Record<string, string> = Object.assign(Object.create(null), current);
    delete next[msg.key];
    return { next, changed: true };
  }

  if (msg.op === "set") {
    if (!isSafeStorageKey(msg.key) || typeof msg.value !== "string") {
      return { next: current, changed: false };
    }
    const alreadyExists = Object.prototype.hasOwnProperty.call(current, msg.key);
    if (alreadyExists && current[msg.key] === msg.value) {
      return { next: current, changed: false };
    }
    if (!alreadyExists && Object.keys(current).length >= PREVIEW_STORAGE_MAX_KEYS) {
      return { next: current, changed: false };
    }
    const next: Record<string, string> = Object.assign(Object.create(null), current);
    next[msg.key] = msg.value;
    if (new TextEncoder().encode(JSON.stringify(next)).length > PREVIEW_STORAGE_MAX_BYTES) {
      return { next: current, changed: false };
    }
    return { next, changed: true };
  }

  return { next: current, changed: false };
}

export function readLocalPreviewStorage(pid: string): PreviewStorageSnapshot | null {
  if (!pid || typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(previewStorageKey(pid));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PreviewStorageSnapshot>;
    if (!parsed || typeof parsed !== "object") return null;
    const data = sanitizeStorageData(parsed.data);
    const updated_at =
      typeof parsed.updated_at === "number" && Number.isFinite(parsed.updated_at)
        ? parsed.updated_at
        : 0;
    return { data, updated_at };
  } catch {
    return null;
  }
}

export function writeLocalPreviewStorage(pid: string, snapshot: PreviewStorageSnapshot): void {
  if (!pid || typeof window === "undefined") return;
  try {
    const payload = {
      data: sanitizeStorageData(snapshot.data),
      updated_at: snapshot.updated_at,
    };
    window.localStorage.setItem(previewStorageKey(pid), JSON.stringify(payload));
  } catch {
    // Ignore quota or storage restriction errors on host
  }
}

export function clearLocalPreviewStorage(pid: string): void {
  if (!pid || typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(previewStorageKey(pid));
  } catch {
    // Ignore storage errors
  }
}

export function pickNewerSnapshot(
  local: PreviewStorageSnapshot | null,
  remote: PreviewStorageSnapshot | null,
): { chosen: PreviewStorageSnapshot; needsPush: boolean } {
  const empty: PreviewStorageSnapshot = { data: Object.create(null), updated_at: 0 };
  if (!local && !remote) {
    return { chosen: empty, needsPush: false };
  }
  if (local && !remote) {
    const hasData = Object.keys(local.data).length > 0;
    return { chosen: local, needsPush: hasData || local.updated_at > 0 };
  }
  if (!local && remote) {
    return { chosen: remote, needsPush: false };
  }
  const l = local as PreviewStorageSnapshot;
  const r = remote as PreviewStorageSnapshot;
  if (l.updated_at > r.updated_at) {
    return { chosen: l, needsPush: true };
  }
  if (l.updated_at === 0 && r.updated_at === 0 && Object.keys(l.data).length > 0 && Object.keys(r.data).length === 0) {
    return { chosen: l, needsPush: true };
  }
  return { chosen: r, needsPush: false };
}
