// 页面入口：导航、章节卡片、搜索、阅读面板与阅读进度。
// 内容来自 data.js，持久化通过 storage.js，首页示意图由 flow.js 负责，实验室由 lab.js 负责。

import { chapters, searchChapters } from './data.js';
import { loadProgress, saveProgress } from './storage.js';
import { renderFlowDiagram } from './flow.js';
import { initLabs } from './lab.js';

const $ = (id) => document.getElementById(id);

/* ---------- 阅读进度 ---------- */
const progress = loadProgress(); // { 章节id: 0~100 }
let activeChapter = null;

function persist() {
  saveProgress(progress);
}

function statusOf(pct) {
  if (pct >= 100) return { label: '已完成', className: 'pill--done' };
  if (pct > 0) return { label: '进行中', className: 'pill--doing' };
  return { label: '未开始', className: 'pill--todo' };
}

function refreshCard(id) {
  const card = document.querySelector(`.card[data-id="${id}"]`);
  if (!card) return;
  const pct = progress[id] || 0;
  const status = statusOf(pct);
  card.querySelector('.bar i').style.width = pct + '%';
  const pill = card.querySelector('.pill');
  pill.textContent = status.label;
  pill.className = 'pill ' + status.className;
}

function refreshOverall() {
  const done = chapters.filter((c) => (progress[c.id] || 0) >= 100).length;
  $('overall-text').textContent = `已完成 ${done} / ${chapters.length}`;
  $('overall-bar').style.width = (done / chapters.length) * 100 + '%';
}

/* ---------- 章节卡片与搜索 ---------- */
function renderCards() {
  const grid = $('chapter-grid');
  grid.replaceChildren(
    ...chapters.map((chapter, i) => {
      const card = document.createElement('article');
      card.className = 'card';
      card.dataset.id = chapter.id;
      card.tabIndex = 0;
      card.setAttribute('role', 'button');
      card.setAttribute('aria-label', `打开章节：${chapter.title}`);
      card.innerHTML = `
        <div class="card__head">
          <span class="card__num">${String(i + 1).padStart(2, '0')}</span>
          <h3 class="card__title">${chapter.title}</h3>
          <span class="pill pill--todo">未开始</span>
        </div>
        <p class="card__summary">${chapter.summary}</p>
        <p class="card__meta">约 ${chapter.minutes} 分钟 · ${chapter.keywords.slice(0, 3).join(' / ')}</p>
        <div class="card__progress">
          <span>阅读进度</span>
          <div class="bar"><i></i></div>
        </div>`;
      card.addEventListener('click', () => openChapter(chapter.id));
      card.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          openChapter(chapter.id);
        }
      });
      return card;
    })
  );
  chapters.forEach((c) => refreshCard(c.id));
}

function applySearch(query) {
  const matched = new Set(searchChapters(query).map((c) => c.id));
  let visible = 0;
  document.querySelectorAll('.card').forEach((card) => {
    const show = matched.has(card.dataset.id);
    card.hidden = !show;
    if (show) visible += 1;
  });
  const empty = $('empty-state');
  empty.hidden = visible > 0;
  $('empty-query').textContent = query.trim();
}

/* ---------- 阅读面板 ---------- */
/** 极简 Java 代码高亮：注释、字符串、注解、关键字 */
function highlightJava(src) {
  const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const re = /(\/\/[^\n]*)|("(?:[^"\\\n]|\\.)*")|(@\w+)|(\b(?:abstract|class|final|if|else|import|new|public|return|static|this|void|long|double)\b)/g;
  let out = '';
  let last = 0;
  let m;
  while ((m = re.exec(src))) {
    out += esc(src.slice(last, m.index));
    const cls = m[1] ? 'com' : m[2] ? 'str' : m[3] ? 'ann' : 'kw';
    out += `<span class="tok-${cls}">${esc(m[0])}</span>`;
    last = m.index + m[0].length;
  }
  return out + esc(src.slice(last));
}

function renderChapter(chapter) {
  $('reader-title').textContent = chapter.title;
  $('reader-meta').textContent = `约 ${chapter.minutes} 分钟 · ${chapter.keywords.slice(0, 4).join(' / ')}`;
  $('reader-body').innerHTML = [
    ...chapter.paragraphs.map((p) => `<p>${p}</p>`),
    `<div class="code"><div class="code__caption">${chapter.code.caption}</div><pre><code>${highlightJava(chapter.code.source)}</code></pre></div>`,
    `<blockquote class="takeaway">${chapter.takeaway}</blockquote>`,
  ].join('');
  $('reader-body').scrollTop = 0;
  const idx = chapters.indexOf(chapter);
  $('reader-prev').disabled = idx === 0;
  $('reader-next').disabled = idx === chapters.length - 1;
  updateReaderProgress();
}

function updateReaderProgress() {
  if (!activeChapter) return;
  const body = $('reader-body');
  const max = body.scrollHeight - body.clientHeight;
  let pct = progress[activeChapter] || 0;
  if (max > 0) {
    const scrolled = Math.round((body.scrollTop / max) * 100);
    pct = Math.max(pct, scrolled >= 98 ? 100 : scrolled);
  } else if (body.scrollHeight > 0) {
    pct = 100; // 内容不足一屏，打开即视为读完
  }
  progress[activeChapter] = pct;
  $('reader-progress-text').textContent = `阅读进度 ${pct}%`;
  $('reader-bar').style.width = pct + '%';
  $('reader-complete').hidden = pct >= 100;
  refreshCard(activeChapter);
  refreshOverall();
  persist();
}

function openChapter(id) {
  activeChapter = id;
  renderChapter(chapters.find((c) => c.id === id));
  $('reader').hidden = false;
  $('reader-backdrop').hidden = false;
  document.body.classList.add('reader-open');
  $('reader-close').focus();
}

function closeChapter() {
  if (!activeChapter) return;
  $('reader').hidden = true;
  $('reader-backdrop').hidden = true;
  document.body.classList.remove('reader-open');
  const card = document.querySelector(`.card[data-id="${activeChapter}"]`);
  if (card) card.focus();
  activeChapter = null;
}

/* ---------- 导航 ---------- */
function initNavigation() {
  const reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  document.querySelectorAll('a[href^="#"]').forEach((link) => {
    link.addEventListener('click', (e) => {
      const target = document.querySelector(link.getAttribute('href'));
      if (!target) return;
      e.preventDefault();
      target.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'start' });
    });
  });
}

function initReader() {
  $('reader-body').addEventListener('scroll', updateReaderProgress);
  $('reader-close').addEventListener('click', closeChapter);
  $('reader-backdrop').addEventListener('click', closeChapter);
  $('reader-complete').addEventListener('click', () => {
    progress[activeChapter] = 100;
    updateReaderProgress();
  });
  $('reader-prev').addEventListener('click', () => {
    const idx = chapters.findIndex((c) => c.id === activeChapter);
    if (idx > 0) {
      activeChapter = chapters[idx - 1].id;
      renderChapter(chapters[idx - 1]);
    }
  });
  $('reader-next').addEventListener('click', () => {
    const idx = chapters.findIndex((c) => c.id === activeChapter);
    if (idx < chapters.length - 1) {
      activeChapter = chapters[idx + 1].id;
      renderChapter(chapters[idx + 1]);
    }
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && activeChapter) closeChapter();
  });
}

/* ---------- 启动 ---------- */
renderCards();
refreshOverall();
initNavigation();
initReader();
initLabs();
renderFlowDiagram($('hero-diagram'));
$('search').addEventListener('input', (e) => applySearch(e.target.value));
