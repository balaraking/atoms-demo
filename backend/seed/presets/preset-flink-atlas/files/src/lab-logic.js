// 实验室的"纯逻辑"：窗口分配、Watermark 推进、迟到判定。
// 本文件不访问任何 DOM，可以在 Node 中直接 import 做验证。
//
// 时间单位统一为"秒"（整数），窗口是左闭右开区间 [start, end)，
// 与 Flink 一致：窗口的 maxTimestamp = end - 1，当 Watermark >= end - 1 时窗口触发。

/* ---------- 随机数与测试数据 ---------- */

/** 可复现的伪随机数生成器（mulberry32），保证同样的参数得到同样的实验结果 */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 生成一串事件时间递增、带少量抖动的事件，作为窗口实验的输入 */
export function generateEvents(count, seed = 1) {
  const rnd = mulberry32(seed);
  const events = [];
  for (let i = 0; i < count; i++) {
    events.push({ id: 'e' + (i + 1), ts: i * 4 + Math.floor(rnd() * 3) });
  }
  return events;
}

/**
 * 根据乱序程度打乱到达顺序。disorder=0 完全按时间顺序到达，越大越乱。
 * 做法是：以 disorder 的概率从"完全打乱"的队列取数据，否则从"有序"队列取。
 */
export function shuffleOrder(events, disorder = 0, seed = 1) {
  const sorted = [...events].sort((a, b) => a.ts - b.ts);
  if (disorder <= 0) return sorted;
  const rnd = mulberry32(seed + 99);
  const shuffled = [...sorted];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  const used = new Set();
  const out = [];
  let a = 0;
  let b = 0;
  while (out.length < sorted.length) {
    let pick = null;
    if (rnd() < disorder) {
      while (b < shuffled.length && used.has(shuffled[b].id)) b++;
      if (b < shuffled.length) pick = shuffled[b++];
    }
    if (!pick) {
      while (a < sorted.length && used.has(sorted[a].id)) a++;
      pick = sorted[a++];
    }
    used.add(pick.id);
    out.push(pick);
  }
  return out;
}

/* ---------- 窗口分配（与 Flink 的 WindowAssigner 语义一致） ---------- */

/** 滚动窗口：每条数据只属于一个窗口 [floor(ts/size)*size, +size) */
export function tumblingWindows(ts, size) {
  const start = Math.floor(ts / size) * size;
  return [{ start, end: start + size }];
}

/** 滑动窗口：所有满足 start <= ts < start+size 且 start 是 slide 整数倍的窗口 */
export function slidingWindows(ts, size, slide) {
  const result = [];
  const lastStart = ts - (((ts % slide) + slide) % slide);
  for (let start = lastStart; start > ts - size; start -= slide) {
    result.push({ start, end: start + size });
  }
  return result.sort((a, b) => a.start - b.start);
}

/** 单条事件在给定配置下会被分配到的窗口 */
export function assignWindows(type, ts, { size, slide, gap }) {
  if (type === 'tumbling') return tumblingWindows(ts, size);
  if (type === 'sliding') return slidingWindows(ts, size, slide);
  return [{ start: ts, end: ts + gap }]; // 会话窗口：先各自成窗，再合并
}

/** 会话窗口合并：按时间排序后，间隔小于 gap 的事件归入同一个窗口 */
export function mergeSessionWindows(events, gap) {
  const windows = [];
  for (const e of [...events].sort((a, b) => a.ts - b.ts)) {
    const last = windows[windows.length - 1];
    if (last && e.ts < last.end) {
      last.end = e.ts + gap;
      last.eventIds.push(e.id);
    } else {
      windows.push({ start: e.ts, end: e.ts + gap, eventIds: [e.id] });
    }
  }
  return windows;
}

/* ---------- 实验一：窗口 + Watermark 回放 ---------- */

/**
 * 按到达顺序回放事件，模拟 Flink 窗口算子的行为：
 *  - 每条事件到达时，先用"当前 Watermark"判断它属于的窗口是否已经触发（end-1 <= wm）；
 *  - 已触发的窗口会丢弃该事件（未配置允许延迟时）；
 *  - 处理完事件后更新 Watermark = max(已见最大事件时间 - watermarkDelay, 旧 wm)。
 * 返回到达步骤、窗口列表和统计信息。
 */
export function simulateWindows(config) {
  const { type, size = 10, slide = 5, gap = 5, disorder = 0, watermarkDelay = 0, events, seed = 1 } = config;
  const arrival = shuffleOrder(events, disorder, seed);
  const windows = [];
  const findWindow = (w) => windows.find((o) => o.start === w.start && o.end === w.end);
  const ensureWindow = (w) => {
    let o = findWindow(w);
    if (!o) {
      o = { start: w.start, end: w.end, eventIds: [], lateUpdates: 0 };
      windows.push(o);
    }
    return o;
  };

  let watermark = -Infinity;
  let maxSeen = -Infinity;
  const steps = [];

  for (const e of arrival) {
    const assigned = assignWindows(type, e.ts, { size, slide, gap });
    const open = assigned.filter((w) => w.end - 1 > watermark);
    const late = open.length === 0;
    let targets = [];
    if (!late) {
      if (type === 'session') {
        // 与已有会话窗口合并（对应 Flink 的 MergingWindowSet）
        const merged = { start: e.ts, end: e.ts + gap, eventIds: [], lateUpdates: 0 };
        for (let i = windows.length - 1; i >= 0; i--) {
          const o = windows[i];
          if (o.start < merged.end && merged.start < o.end) {
            merged.start = Math.min(merged.start, o.start);
            merged.end = Math.max(merged.end, o.end);
            merged.eventIds.push(...o.eventIds);
            merged.lateUpdates += o.lateUpdates;
            windows.splice(i, 1);
          }
        }
        windows.push(merged);
        targets = [merged];
      } else {
        targets = open.map(ensureWindow);
      }
      targets.forEach((w) => w.eventIds.push(e.id));
    }
    maxSeen = Math.max(maxSeen, e.ts);
    watermark = Math.max(watermark, maxSeen - watermarkDelay);
    steps.push({
      event: e,
      targets,
      late,
      partiallyLate: !late && open.length < assigned.length,
      watermark,
    });
  }

  windows.sort((a, b) => a.start - b.start);
  windows.forEach((w, i) => {
    w.index = i + 1;
    w.fired = w.end - 1 <= watermark;
  });
  return {
    steps,
    windows,
    arrival,
    finalWatermark: watermark,
    stats: {
      windowCount: windows.length,
      firedCount: windows.filter((w) => w.fired).length,
      lateCount: steps.filter((s) => s.late).length,
      partiallyLateCount: steps.filter((s) => s.partiallyLate).length,
    },
  };
}

/* ---------- 实验二：逐条推进的 Watermark 步进器 ---------- */

export const WATERMARK_EVENTS = [2, 5, 9, 12, 4, 15, 11, 8, 20, 14].map((ts, i) => ({ id: 's' + (i + 1), ts }));

/**
 * 创建一个可以"下一步"逐步推进的 Watermark 模拟器。
 * 每一步：取队列中的下一条事件 -> 判断是否迟到 -> 更新 Watermark -> 触发/清理窗口。
 * 不依赖 DOM，状态完全保存在返回对象里。
 */
export function createWatermarkStepper({ events = WATERMARK_EVENTS, windowSize = 10, delay = 3, allowedLateness = 0 } = {}) {
  const state = {
    queue: events.map((e) => ({ ...e })),
    index: 0,
    watermark: -Infinity,
    maxSeen: -Infinity,
    windows: [], // { start, end, events, fired, refires, cleaned }
    dropped: [],
    log: [],
    finished: false,
  };

  const windowOf = (ts) => tumblingWindows(ts, windowSize)[0];
  const windowState = (w) => {
    let ws = state.windows.find((o) => o.start === w.start);
    if (!ws) {
      ws = { ...w, events: [], fired: 0, refires: 0, cleaned: false };
      state.windows.push(ws);
    }
    return ws;
  };
  const cleanupTime = (ws) => ws.end - 1 + allowedLateness;

  /** 推进 Watermark：触发所有 end-1 <= wm 的窗口，清理已超过允许延迟的窗口状态 */
  function advance(target) {
    const fired = [];
    const cleaned = [];
    state.windows.forEach((ws) => {
      if (ws.end - 1 <= target && (ws.fired === 0 || ws.refires > 0)) {
        ws.fired += 1;
        ws.refires = 0;
        fired.push(ws);
      }
      if (!ws.cleaned && allowedLateness >= 0 && cleanupTime(ws) <= target) {
        ws.cleaned = true;
        cleaned.push(ws);
      }
    });
    state.watermark = target;
    return { fired, cleaned };
  }

  /** 处理下一条事件 */
  function step() {
    if (state.finished || state.index >= state.queue.length) return null;
    const e = state.queue[state.index++];
    const w = windowOf(e.ts);
    const isLate = w.end - 1 <= state.watermark;
    let action = 'added';
    let ws = windowState(w);
    if (isLate) {
      if (allowedLateness > 0 && !ws.cleaned) {
        ws.events.push(e);
        ws.refires += 1;
        action = 'late-added';
      } else {
        state.dropped.push(e);
        action = 'dropped';
      }
    } else {
      ws.events.push(e);
    }
    state.maxSeen = Math.max(state.maxSeen, e.ts);
    const { fired, cleaned } = advance(Math.max(state.watermark, state.maxSeen - delay));
    const entry = { event: e, action, window: ws, fired, cleaned, watermark: state.watermark };
    state.log.push(entry);
    return entry;
  }

  /** 结束流：发出 MAX_WATERMARK，所有剩余窗口都会触发 */
  function finish() {
    const { fired, cleaned } = advance(Infinity);
    state.finished = true;
    const entry = { event: null, action: 'finished', fired, cleaned, watermark: Infinity };
    state.log.push(entry);
    return entry;
  }

  return { state, step, finish };
}
