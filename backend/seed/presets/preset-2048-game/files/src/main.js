/**
 * main.js — 把各模块串起来：保存当前棋局，调用规则模块，再交给渲染模块画出来。
 */

import { createState, move, continueAfterWin } from './game.js';
import { loadBest, saveBest } from './storage.js';
import { createRenderer } from './renderer.js';
import { bindControls } from './controls.js';

const MOVE_LOCK_MS = 130; // 滑动动画播放期间暂不接收新输入，避免动画错乱

const byId = (id) => document.getElementById(id);

const els = {
  board: byId('board'),
  tiles: byId('tiles'),
  score: byId('score'),
  best: byId('best'),
  moves: byId('moves'),
  newGame: byId('new-game'),
  undo: byId('undo'),
  retry: byId('retry'),
  keepGoing: byId('keep-going'),
  restart: byId('restart'),
};

const renderer = createRenderer(els.tiles, {
  over: byId('overlay-over'),
  won: byId('overlay-won'),
});

// ---------- 当前这一局的状态 ----------

let current;          // 当前棋局（见 game.js 的 state）
let history = null;   // 上一步有效移动之前的棋局，用于「撤销一步」；只能撤销一步
let best = loadBest(); // 历史最高分
let locked = false;   // 动画播放中

function startNewGame() {
  current = createState();
  history = null;
  locked = false;
  refresh();
}

function doMove(direction) {
  const winOverlayShowing = current.won && !current.keepGoing;
  if (locked || current.over || winOverlayShowing) return;

  const result = move(current, direction);
  if (!result.moved) return; // 这一步什么都没变，不计步数

  history = current;
  current = result.state;
  if (current.score > best) {
    best = current.score;
    saveBest(best);
  }
  refresh(result.gained, result.merges);

  locked = true;
  setTimeout(() => { locked = false; }, MOVE_LOCK_MS);
}

function undo() {
  if (!history) return;
  current = history;
  history = null;
  locked = false;
  refresh();
}

function keepGoing() {
  current = continueAfterWin(current);
  refresh();
}

// ---------- 把当前棋局同步到页面 ----------

function refresh(gained = 0, merges = []) {
  renderer.render(current, merges);

  const overlay = current.over ? 'over'
    : current.won && !current.keepGoing ? 'won'
    : null;
  renderer.setOverlay(overlay);

  els.score.textContent = current.score;
  els.best.textContent = best;
  els.moves.textContent = current.moves;
  els.undo.disabled = !history;

  if (gained > 0) bump(els.score);
}

/** 让分数数字轻轻放大一下，提示「加分了」 */
function bump(el) {
  el.classList.remove('is-bumping');
  void el.offsetWidth; // 强制重排，这样连续加分时动画也能重新播放
  el.classList.add('is-bumping');
}

// ---------- 绑定输入 ----------

bindControls({
  board: els.board,
  newGameButton: els.newGame,
  undoButton: els.undo,
  onMove: doMove,
  onNewGame: startNewGame,
  onUndo: undo,
});

els.retry.addEventListener('click', startNewGame);
els.restart.addEventListener('click', startNewGame);
els.keepGoing.addEventListener('click', keepGoing);

startNewGame();
