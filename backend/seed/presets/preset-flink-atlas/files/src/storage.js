// 安全的本地存储。
// 页面可能运行在沙箱 iframe（opaque origin）里，此时访问 localStorage 会抛出 SecurityError；
// 这里把所有读写包在 try/catch 中，失败时退回到内存对象，保证页面不会报错。
// 不依赖 window.top、cookie 或同源 fetch。

const STORAGE_KEY = 'flink-atlas-progress';
const memoryStore = {};

function readRaw(key) {
  try {
    return window.localStorage.getItem(key);
  } catch (e) {
    return Object.prototype.hasOwnProperty.call(memoryStore, key) ? memoryStore[key] : null;
  }
}

function writeRaw(key, value) {
  try {
    window.localStorage.setItem(key, value);
  } catch (e) {
    memoryStore[key] = value; // 存储不可用：仅保存在内存中
  }
}

/** 读取阅读进度，返回 { 章节id: 0~100 }；数据损坏时返回空对象 */
export function loadProgress() {
  const raw = readRaw(STORAGE_KEY);
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch (e) {
    return {};
  }
}

/** 保存阅读进度；任何失败都被静默处理 */
export function saveProgress(progress) {
  try {
    writeRaw(STORAGE_KEY, JSON.stringify(progress));
  } catch (e) {
    /* 忽略：进度保存失败不影响阅读 */
  }
}
