/**
 * storage.js — 最高分的本地保存。
 *
 * 页面可能运行在沙盒 iframe 里（opaque origin），此时只要访问
 * window.localStorage 就会直接抛出 SecurityError。所以这里所有存储操作
 * 都包在 try/catch 里；存储不可用时退回到内存变量，游戏照常可玩，
 * 只是刷新后最高分不再保留。
 */

const KEY = 'preset-2048-game:best';

let memoryBest = 0;   // 存储不可用时的备用值
let storage = null;

try {
  storage = window.localStorage;
} catch {
  storage = null;
}

/** 读取最高分；读不到或格式不对时返回 0 */
export function loadBest() {
  try {
    const raw = storage ? storage.getItem(KEY) : null;
    const value = raw ? parseInt(raw, 10) : NaN;
    return Number.isFinite(value) && value > 0 ? value : memoryBest;
  } catch {
    return memoryBest;
  }
}

/** 保存最高分；失败时静默忽略 */
export function saveBest(value) {
  memoryBest = value;
  try {
    if (storage) storage.setItem(KEY, String(value));
  } catch {
    // 存储被禁用：忽略即可
  }
}
