/**
 * renderer.js — 把棋盘数据画到页面上，并负责滑动 / 弹出动画。
 *
 * 每个方块对应一个带 data-id 的绝对定位元素，放在 #tiles 层里。
 * 移动时只改元素的 left / top，由 CSS transition 完成滑动；
 * 被合并掉的方块先滑到目标位置，动画结束后再从页面删除。
 */

const SLIDE_MS = 120; // 与 board.css 中 .tile 的 transition 时长保持一致

export function createRenderer(tilesLayer, overlays) {
  const elements = new Map(); // 方块 id → DOM 元素

  function positionAt(el, tile) {
    el.style.left = tile.col * 25 + '%';
    el.style.top = tile.row * 25 + '%';
  }

  function setValue(el, value) {
    el.dataset.value = value > 2048 ? 'super' : String(value);
    el.dataset.digits = String(value).length;
    el.firstElementChild.textContent = value;
  }

  function createEl(tile) {
    const el = document.createElement('div');
    el.className = 'tile tile-spawn';
    el.dataset.id = tile.id;
    const face = document.createElement('div');
    face.className = 'tile-face';
    el.appendChild(face);
    positionAt(el, tile);
    setValue(el, tile.value);
    tilesLayer.appendChild(el);
    elements.set(tile.id, el);
    return el;
  }

  function removeEl(id) {
    const el = elements.get(id);
    if (el) el.remove();
    elements.delete(id);
  }

  /**
   * 按新的 state 更新画面。
   * merges 是本次移动中发生的合并（见 game.js 的 move），用来播放合并动画。
   */
  function render(state, merges = []) {
    const mergedAway = new Set(merges.map((m) => m.from));
    const mergedInto = new Set(merges.map((m) => m.into));

    // 1. 被吞掉的方块：滑到它合并进去的那个方块的位置，然后删除
    for (const { into, from } of merges) {
      const el = elements.get(from);
      const target = state.tiles.find((t) => t.id === into);
      if (!el || !target) continue;
      positionAt(el, target);
      setTimeout(() => removeEl(from), SLIDE_MS + 20);
    }

    // 2. 现有的每个方块：移动到新位置；新出现的方块创建元素
    for (const tile of state.tiles) {
      const el = elements.get(tile.id) || createEl(tile);
      positionAt(el, tile);

      if (mergedInto.has(tile.id)) {
        // 合并出的方块：等滑动结束后再换成新数字并弹出
        setTimeout(() => setValue(el, tile.value), SLIDE_MS);
        el.classList.remove('tile-merged');
        void el.offsetWidth; // 强制重排，让同一个方块连续合并时也能重新播放动画
        el.classList.add('tile-merged');
      } else {
        setValue(el, tile.value);
        el.classList.remove('tile-merged');
      }
    }

    // 3. 清理已经不在棋盘上的方块（例如撤销之后）
    for (const id of elements.keys()) {
      const stillOnBoard = state.tiles.some((t) => t.id === id);
      if (!stillOnBoard && !mergedAway.has(id)) removeEl(id);
    }
  }

  /**
   * 显示 / 隐藏棋盘上的遮罩。
   * kind 为 'over'（游戏结束）、'won'（通关）或 null（全部隐藏）。
   */
  function setOverlay(kind) {
    for (const [name, el] of Object.entries(overlays)) {
      el.classList.toggle('is-visible', name === kind);
    }
  }

  return { render, setOverlay };
}
