// 首页 Hero 右侧的数据流示意图（纯内联 SVG，不依赖任何图表库）。
// 节点：Data Source → Processing → Transformation → Sink，连线上有沿路径移动的光点表示数据流动画。

const SVG_NS = 'http://www.w3.org/2000/svg';

/** 创建 SVG 元素的小工具 */
function svgEl(name, attrs = {}, children = []) {
  const node = document.createElementNS(SVG_NS, name);
  Object.entries(attrs).forEach(([k, v]) => node.setAttribute(k, v));
  children.forEach((c) => node.appendChild(c));
  return node;
}

function text(x, y, content, className) {
  const t = svgEl('text', { x, y, class: className });
  t.textContent = content;
  return t;
}

/** 发光的小图标：圆形底座 + 一个简单的几何图形 */
function nodeIcon(cx, cy, kind) {
  const icon = svgEl('g', { class: 'flow-icon', transform: `translate(${cx} ${cy})` });
  icon.appendChild(svgEl('circle', { r: 11, class: 'flow-icon__ring' }));
  const glyph = {
    source: svgEl('path', { d: 'M-5 -2 V3 A5 2.2 0 0 0 5 3 V-2 A5 2.2 0 0 0 -5 -2 M-5 -2 A5 2.2 0 0 0 5 -2', class: 'flow-icon__glyph' }),
    process: svgEl('g', { class: 'flow-icon__glyph' }, [
      svgEl('circle', { cx: -5, cy: 0, r: 1.8 }),
      svgEl('circle', { cx: 0, cy: 0, r: 1.8 }),
      svgEl('circle', { cx: 5, cy: 0, r: 1.8 }),
    ]),
    transform: svgEl('path', { d: 'M1.5 -7 L-4.5 1.5 H-0.5 L-1.5 7 L4.5 -1.5 H0.5 Z', class: 'flow-icon__glyph' }),
    sink: svgEl('path', { d: 'M0 -6 V3 M-3.5 0 L0 3.5 L3.5 0', class: 'flow-icon__glyph flow-icon__glyph--stroke' }),
  }[kind];
  icon.appendChild(glyph);
  return icon;
}

/** 一个带标题、副标题的节点 */
function node(x, y, w, h, title, subtitle, iconKind, extra = []) {
  const g = svgEl('g', { class: 'flow-node' });
  g.appendChild(svgEl('rect', { x, y, width: w, height: h, rx: 12, class: 'flow-node__box' }));
  g.appendChild(nodeIcon(x + 24, y + 26, iconKind));
  g.appendChild(text(x + 44, y + 31, title, 'flow-node__title'));
  g.appendChild(text(x + 18, y + 60, subtitle, 'flow-node__sub'));
  extra.forEach((e) => g.appendChild(e));
  return g;
}

const WIDTH = 780;
const HEIGHT = 300;

/** 构建静态图形，返回 { svg, paths } */
function buildDiagram() {
  const svg = svgEl('svg', { viewBox: `0 0 ${WIDTH} ${HEIGHT}`, class: 'flow-svg', role: 'img', 'aria-label': 'Flink 数据流示意图' });
  const defs = svgEl('defs');
  defs.appendChild(svgEl('filter', { id: 'flow-glow', x: '-50%', y: '-50%', width: '200%', height: '200%' }, [
    svgEl('feGaussianBlur', { stdDeviation: 2.5, result: 'blur' }),
    svgEl('feMerge', {}, [svgEl('feMergeNode', { in: 'blur' }), svgEl('feMergeNode', { in: 'SourceGraphic' })]),
  ]));
  const gradient = svgEl('linearGradient', { id: 'flow-line', x1: '0', x2: '1' });
  gradient.appendChild(svgEl('stop', { offset: '0', 'stop-color': '#5f86d9' }));
  gradient.appendChild(svgEl('stop', { offset: '1', 'stop-color': '#6fe3a5' }));
  defs.appendChild(gradient);
  svg.appendChild(defs);

  // 连线（先画线，节点盖在上面）
  const pathData = [
    'M170 150 H215',
    'M365 150 H410',
    'M560 150 C582 150 582 75 605 75',
    'M560 150 C582 150 582 155 605 155',
    'M560 150 C582 150 582 235 605 235',
  ];
  const paths = pathData.map((d, i) => {
    const p = svgEl('path', { d, class: 'flow-link', id: 'flow-link-' + i });
    svg.appendChild(p);
    return p;
  });

  // Processing 节点内部的三条 worker 条
  const workers = [0, 1, 2].map((i) =>
    svgEl('rect', { x: 233, y: 167 + i * 14, width: 112, height: 8, rx: 4, class: 'flow-worker', style: `animation-delay: ${i * 0.35}s` })
  );
  svg.appendChild(node(20, 95, 150, 110, 'Data Source', 'Kafka · Log · CDC', 'source'));
  svg.appendChild(node(215, 95, 150, 110, 'Processing', 'Parallelism / Workers', 'process', workers));
  svg.appendChild(node(410, 95, 150, 110, 'Transformation', 'Enrichment · Window', 'transform'));

  // Sink：三个堆叠的小节点
  const sinkGroup = svgEl('g', { class: 'flow-node' });
  sinkGroup.appendChild(text(605, 36, 'Sink', 'flow-node__title flow-node__title--outer'));
  sinkGroup.appendChild(nodeIcon(668, 32, 'sink'));
  ['Kafka', 'DataWarehouse', 'Elasticsearch'].forEach((name, i) => {
    const y = 45 + i * 80;
    sinkGroup.appendChild(svgEl('rect', { x: 605, y, width: 150, height: 60, rx: 12, class: 'flow-node__box flow-node__box--small' }));
    sinkGroup.appendChild(text(680, y + 35, name, 'flow-node__sub flow-node__sub--center'));
  });
  svg.appendChild(sinkGroup);

  // 沿连线移动的光点
  const pulses = paths.flatMap((_, i) =>
    [0, 0.5].map((offset) => {
      const c = svgEl('circle', { r: 3.2, class: 'flow-pulse', filter: 'url(#flow-glow)' });
      svg.appendChild(c);
      return { circle: c, pathIndex: i, offset };
    })
  );
  return { svg, paths, pulses };
}

/** 在容器中渲染示意图并启动动画；返回停止动画的函数 */
export function renderFlowDiagram(container) {
  const { svg, paths, pulses } = buildDiagram();
  container.appendChild(svg);

  const reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (reduceMotion) {
    pulses.forEach(({ circle }, i) => circle.setAttribute('opacity', '0'));
    return () => {};
  }

  const lengths = paths.map((p) => p.getTotalLength());
  let frame = null;
  const start = performance.now();
  const SPEED = 70; // 像素 / 秒

  function tick(now) {
    const t = (now - start) / 1000;
    pulses.forEach(({ circle, pathIndex, offset }) => {
      const len = lengths[pathIndex];
      const progress = ((t * SPEED) / len + offset) % 1;
      const pt = paths[pathIndex].getPointAtLength(progress * len);
      circle.setAttribute('cx', pt.x);
      circle.setAttribute('cy', pt.y);
      circle.setAttribute('opacity', String(Math.sin(progress * Math.PI)));
    });
    frame = requestAnimationFrame(tick);
  }

  // 页面不可见时暂停动画，节省资源
  function onVisibility() {
    if (document.hidden) {
      cancelAnimationFrame(frame);
      frame = null;
    } else if (frame === null) {
      frame = requestAnimationFrame(tick);
    }
  }
  document.addEventListener('visibilitychange', onVisibility);
  frame = requestAnimationFrame(tick);

  return () => {
    cancelAnimationFrame(frame);
    document.removeEventListener('visibilitychange', onVisibility);
  };
}
