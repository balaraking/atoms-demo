// 实验室的界面层：读取控件 -> 调用 lab-logic.js 的纯函数 -> 用 SVG/HTML 画出结果。
// 所有计算都在 lab-logic.js 中，这里只负责"怎么画"。

import { simulateWindows, generateEvents, createWatermarkStepper, WATERMARK_EVENTS } from './lab-logic.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const PALETTE = ['#4f7cff', '#19a35a', '#f08c2e', '#9b5de5', '#2aa7bd', '#e0567a'];
const COLORS = { late: '#e04b4b', warn: '#e0a11a', fired: '#19a35a', axis: '#c5cddd' };

function svgEl(name, attrs = {}, textContent) {
  const node = document.createElementNS(SVG_NS, name);
  Object.entries(attrs).forEach(([k, v]) => node.setAttribute(k, v));
  if (textContent !== undefined) node.textContent = textContent;
  return node;
}
const byId = (id) => document.getElementById(id);
const fmtRange = (w) => `[${w.start}, ${w.end})`;

/* ============ 实验一：窗口与水位线 ============ */

function layoutLanes(windows) {
  // 让相互重叠的窗口带交错排列在不同"泳道"上
  const laneEnds = [];
  windows.forEach((w) => {
    let lane = laneEnds.findIndex((end) => end <= w.start);
    if (lane === -1) {
      lane = laneEnds.length;
      laneEnds.push(0);
    }
    laneEnds[lane] = w.end;
    w.lane = lane;
  });
  return laneEnds.length;
}

function niceStep(span, target) {
  const candidates = [1, 2, 5, 10, 20, 50, 100];
  return candidates.find((c) => span / c <= target) || 100;
}

/** 画出事件点落入彩色窗口带的时间轴 */
function renderWindowTimeline(result, events) {
  const { windows, steps } = result;
  const lanes = layoutLanes(windows);
  const PAD = 28;
  const EVENT_ROW = 40;
  const LANE_H = 34;
  const AXIS_H = 28;
  const W = 1000;
  const H = EVENT_ROW + lanes * LANE_H + AXIS_H;
  const tMin = Math.min(0, ...windows.map((w) => w.start));
  const tMax = Math.max(...events.map((e) => e.ts + 1), ...windows.map((w) => w.end));
  const x = (t) => PAD + ((t - tMin) / (tMax - tMin)) * (W - PAD * 2);
  const colorOf = (w) => PALETTE[(w.index - 1) % PALETTE.length];

  const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, class: 'lab-svg' });

  // 坐标轴
  const step = niceStep(tMax - tMin, 10);
  for (let t = Math.ceil(tMin / step) * step; t <= tMax; t += step) {
    svg.appendChild(svgEl('line', { x1: x(t), x2: x(t), y1: EVENT_ROW, y2: H - AXIS_H + 6, class: 'lab-grid' }));
    svg.appendChild(svgEl('text', { x: x(t), y: H - 8, class: 'lab-axis', 'text-anchor': 'middle' }, `${t}s`));
  }

  // 窗口带
  windows.forEach((w) => {
    const y = EVENT_ROW + w.lane * LANE_H + 4;
    const g = svgEl('g', { class: w.fired ? 'lab-window lab-window--fired' : 'lab-window' });
    g.appendChild(svgEl('title', {}, `窗口 W${w.index} ${fmtRange(w)}：${w.eventIds.length} 条事件${w.fired ? '，已触发' : '，等待 Watermark'}`));
    g.appendChild(svgEl('rect', { x: x(w.start) + 1, y, width: Math.max(2, x(w.end) - x(w.start) - 2), height: LANE_H - 10, rx: 5, fill: colorOf(w) }));
    const label = `W${w.index} ${fmtRange(w)} · ${w.eventIds.length} 条${w.fired ? ' ✓' : ''}`;
    g.appendChild(svgEl('text', { x: x(w.start) + 6, y: y + LANE_H / 2 - 1, class: 'lab-window__label' }, label));
    svg.appendChild(g);
  });

  // 事件点 + 到所属窗口的连线
  steps.forEach((s) => {
    const ex = x(s.event.ts);
    const ey = EVENT_ROW / 2;
    s.targets.forEach((w) => {
      const ly = EVENT_ROW + w.lane * LANE_H + LANE_H / 2 - 1;
      svg.appendChild(svgEl('line', { x1: ex, x2: ex, y1: ey + 6, y2: ly, class: 'lab-lead', stroke: colorOf(w) }));
    });
    const dot = svgEl('g', { class: 'lab-event' });
    dot.appendChild(svgEl('title', {}, `事件 ${s.event.id} ts=${s.event.ts}${s.late ? '（迟到，丢弃）' : s.partiallyLate ? '（部分窗口已关闭）' : ''}`));
    if (s.late) {
      dot.appendChild(svgEl('line', { x1: ex - 5, x2: ex + 5, y1: ey - 5, y2: ey + 5, stroke: COLORS.late, 'stroke-width': 2 }));
      dot.appendChild(svgEl('line', { x1: ex - 5, x2: ex + 5, y1: ey + 5, y2: ey - 5, stroke: COLORS.late, 'stroke-width': 2 }));
    } else {
      dot.appendChild(svgEl('circle', { cx: ex, cy: ey, r: 6.5, fill: colorOf(s.targets[0]), stroke: s.partiallyLate ? COLORS.warn : '#fff', 'stroke-width': 2 }));
    }
    svg.appendChild(dot);
  });
  return svg;
}

function initWindowLab() {
  const root = byId('lab-windows');
  if (!root) return;
  const controls = {
    type: byId('win-type'),
    size: byId('win-size'),
    slide: byId('win-slide'),
    gap: byId('win-gap'),
    disorder: byId('win-disorder'),
    delay: byId('win-delay'),
    count: byId('win-count'),
  };
  const num = (el) => Number(el.value);

  function update() {
    const type = controls.type.value;
    // 只显示当前窗口类型需要的参数
    byId('win-slide-group').hidden = type !== 'sliding';
    byId('win-gap-group').hidden = type !== 'session';
    byId('win-size-group').hidden = type === 'session';
    ['size', 'slide', 'gap', 'disorder', 'delay', 'count'].forEach((k) => {
      const out = byId('win-' + k + '-value');
      if (out) out.textContent = num(controls[k]) + (k === 'disorder' ? '%' : k === 'count' ? ' 条' : ' 秒');
    });

    const events = generateEvents(num(controls.count), 3);
    const result = simulateWindows({
      type,
      size: num(controls.size),
      slide: num(controls.slide),
      gap: num(controls.gap),
      disorder: num(controls.disorder) / 100,
      watermarkDelay: num(controls.delay),
      events,
    });
    const { stats } = result;
    byId('win-summary').innerHTML = `
      <div class="stat"><b>${stats.windowCount}</b><span>个窗口</span></div>
      <div class="stat"><b>${stats.firedCount}</b><span>已触发</span></div>
      <div class="stat ${stats.lateCount ? 'stat--bad' : ''}"><b>${stats.lateCount}</b><span>条事件迟到丢弃</span></div>
      <div class="stat ${stats.partiallyLateCount ? 'stat--warn' : ''}"><b>${stats.partiallyLateCount}</b><span>条部分迟到</span></div>`;
    byId('win-explain').textContent = `到达顺序按 ${num(controls.disorder)}% 乱序打乱；Watermark 延迟 D = ${num(controls.delay)} 秒，所以当前 Watermark = ${result.finalWatermark} 秒。`;

    const holder = byId('win-timeline');
    holder.replaceChildren(renderWindowTimeline(result, events));

    // 到达顺序
    byId('win-arrival').replaceChildren(
      ...result.steps.map((s) => {
        const chip = document.createElement('span');
        chip.className = 'chip' + (s.late ? ' chip--late' : s.partiallyLate ? ' chip--warn' : '');
        chip.textContent = `${s.event.ts}`;
        chip.title = `事件 ${s.event.id}（ts=${s.event.ts}）${s.late ? '：迟到，被丢弃' : ''}`;
        return chip;
      })
    );
  }

  Object.values(controls).forEach((el) => el.addEventListener('input', update));
  update();
}

/* ============ 实验二：Watermark 步进 ============ */

function describeStep(entry, cfg) {
  if (entry.action === 'finished') return '流结束：发出 MAX_WATERMARK，所有剩余窗口触发。';
  const ts = entry.event.ts;
  const win = fmtRange(entry.window);
  if (entry.action === 'added') return `事件 ts=${ts} 加入窗口 ${win}。`;
  if (entry.action === 'late-added') return `事件 ts=${ts} 迟到，但在允许延迟 L=${cfg.allowedLateness} 秒内，更新窗口 ${win} 并再次触发。`;
  return `事件 ts=${ts} 迟到（窗口 ${win} 已触发，且没有可用的允许延迟），被丢弃。`;
}

function renderStepper(stepper, cfg) {
  const { state } = stepper;
  const wm = state.watermark;
  byId('wm-value').textContent = wm === -Infinity ? '—（尚无事件）' : wm === Infinity ? 'MAX_WATERMARK' : `${wm} 秒`;
  byId('wm-detail').textContent =
    state.maxSeen === -Infinity ? 'Watermark 将在第一条事件到达后出现' : `已见最大事件时间 ${state.maxSeen} − 延迟 D ${cfg.delay} = ${state.maxSeen - cfg.delay}`;

  // 时间轴：窗口带 + 已接受的事件 + 迟到丢弃的事件 + Watermark 线
  const tMax = Math.max(...state.windows.map((w) => w.end), ...state.queue.map((e) => e.ts + 1), cfg.windowSize);
  const W = 1000;
  const PAD = 28;
  const H = 130;
  const x = (t) => PAD + (t / tMax) * (W - PAD * 2);
  const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, class: 'lab-svg' });

  for (let t = 0; t <= tMax; t += niceStep(tMax, 12)) {
    svg.appendChild(svgEl('text', { x: x(t), y: H - 6, class: 'lab-axis', 'text-anchor': 'middle' }, `${t}s`));
  }
  state.windows.forEach((w, i) => {
    const color = PALETTE[i % PALETTE.length];
    const g = svgEl('g', { class: w.fired ? 'lab-window lab-window--fired' : 'lab-window' });
    g.appendChild(svgEl('rect', { x: x(w.start) + 1, y: 56, width: x(w.end) - x(w.start) - 2, height: 34, rx: 5, fill: color }));
    g.appendChild(svgEl('text', { x: x(w.start) + 6, y: 78, class: 'lab-window__label' }, `${fmtRange(w)} · ${w.events.length} 条 · 触发 ${w.fired} 次${w.cleaned ? ' · 已清理' : ''}`));
    svg.appendChild(g);
    w.events.forEach((e) => {
      const late = state.log.some((l) => l.event && l.event.id === e.id && l.action === 'late-added');
      svg.appendChild(svgEl('circle', { cx: x(e.ts), cy: 73, r: 5.5, fill: late ? COLORS.warn : color, stroke: '#fff', 'stroke-width': 2 }));
    });
  });
  state.dropped.forEach((e) => {
    const g = svgEl('g', { class: 'lab-event' });
    g.appendChild(svgEl('title', {}, `事件 ts=${e.ts} 迟到被丢弃`));
    g.appendChild(svgEl('line', { x1: x(e.ts) - 5, x2: x(e.ts) + 5, y1: 24, y2: 34, stroke: COLORS.late, 'stroke-width': 2 }));
    g.appendChild(svgEl('line', { x1: x(e.ts) - 5, x2: x(e.ts) + 5, y1: 34, y2: 24, stroke: COLORS.late, 'stroke-width': 2 }));
    svg.appendChild(g);
  });
  if (state.dropped.length) svg.appendChild(svgEl('text', { x: PAD, y: 20, class: 'lab-axis lab-axis--bad' }, '✕ 迟到丢弃'));
  if (wm !== -Infinity && wm !== Infinity) {
    svg.appendChild(svgEl('line', { x1: x(wm), x2: x(wm), y1: 14, y2: 96, class: 'lab-watermark' }));
    svg.appendChild(svgEl('text', { x: x(wm), y: 12, class: 'lab-axis lab-axis--wm', 'text-anchor': 'middle' }, `Watermark = ${wm}`));
  }

  const holder = byId('wm-timeline');
  holder.replaceChildren(svg);

  // 事件队列
  byId('wm-queue').replaceChildren(
    ...state.queue.map((e, i) => {
      const chip = document.createElement('span');
      const log = state.log.find((l) => l.event && l.event.id === e.id);
      chip.className = 'chip' + (i === state.index - 1 ? ' chip--current' : '') + (log && log.action === 'dropped' ? ' chip--late' : log && log.action === 'late-added' ? ' chip--warn' : i < state.index ? ' chip--done' : '');
      chip.textContent = e.ts;
      return chip;
    })
  );

  // 日志
  const list = byId('wm-log');
  list.replaceChildren(
    ...state.log.map((entry) => {
      const li = document.createElement('li');
      const extra = [];
      if (entry.fired.length) extra.push(`触发 ${entry.fired.map(fmtRange).join('、')}`);
      if (entry.cleaned.length) extra.push(`清理状态 ${entry.cleaned.map(fmtRange).join('、')}`);
      if (entry.watermark !== Infinity && entry.action !== 'finished') extra.push(`Watermark → ${entry.watermark}`);
      li.textContent = describeStep(entry, cfg) + (extra.length ? `（${extra.join('；')}）` : '');
      li.className = 'log__item log__item--' + entry.action;
      return li;
    })
  );
  list.scrollTop = list.scrollHeight;
  byId('wm-next').disabled = state.finished || state.index >= state.queue.length;
  byId('wm-finish').disabled = state.finished;
}

function initWatermarkLab() {
  const root = byId('lab-watermark');
  if (!root) return;
  let stepper = null;
  const cfg = () => ({
    windowSize: Number(byId('wm-size').value),
    delay: Number(byId('wm-delay').value),
    allowedLateness: byId('wm-allow').checked ? Number(byId('wm-lateness').value) : 0,
  });

  function reset() {
    stepper = createWatermarkStepper({ events: WATERMARK_EVENTS, ...cfg() });
    byId('wm-lateness').disabled = !byId('wm-allow').checked;
    renderStepper(stepper, cfg());
  }
  byId('wm-next').addEventListener('click', () => {
    if (stepper.step()) renderStepper(stepper, cfg());
  });
  byId('wm-finish').addEventListener('click', () => {
    stepper.finish();
    renderStepper(stepper, cfg());
  });
  ['wm-size', 'wm-delay', 'wm-allow', 'wm-lateness'].forEach((id) => byId(id).addEventListener('change', reset));
  byId('wm-reset').addEventListener('click', reset);
  reset();
}

/** 初始化两个实验 */
export function initLabs() {
  initWindowLab();
  initWatermarkLab();
}
