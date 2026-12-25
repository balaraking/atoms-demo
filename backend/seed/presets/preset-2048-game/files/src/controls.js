/**
 * controls.js — 输入绑定：键盘（方向键 / WASD）、触屏滑动、页面按钮。
 * 这里只负责「识别出用户想做什么，然后调用回调」，不懂游戏规则。
 */

// 按键 → 移动方向
const KEY_TO_DIRECTION = {
  ArrowLeft: 'left',  ArrowRight: 'right',  ArrowUp: 'up',    ArrowDown: 'down',
  a: 'left',          d: 'right',           w: 'up',          s: 'down',
  A: 'left',          D: 'right',           W: 'up',          S: 'down',
};

const SWIPE_MIN_DISTANCE = 24; // 手指至少滑动这么远（像素）才算一次操作

/**
 * @param {object} handlers
 * @param {HTMLElement} handlers.board       棋盘元素，监听触屏滑动
 * @param {HTMLElement} handlers.newGameButton
 * @param {HTMLElement} handlers.undoButton
 * @param {(direction: string) => void} handlers.onMove   direction: 'left' | 'right' | 'up' | 'down'
 * @param {() => void} handlers.onNewGame
 * @param {() => void} handlers.onUndo
 */
export function bindControls({ board, newGameButton, undoButton, onMove, onNewGame, onUndo }) {
  // 键盘
  window.addEventListener('keydown', (event) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return; // 不干扰快捷键
    const direction = KEY_TO_DIRECTION[event.key];
    if (!direction) return;
    event.preventDefault(); // 阻止方向键滚动页面
    onMove(direction);
  });

  // 触屏：记录按下和抬起的位置，比较横向 / 纵向位移
  let startX = 0;
  let startY = 0;
  let tracking = false;

  board.addEventListener('touchstart', (event) => {
    const touch = event.changedTouches[0];
    startX = touch.clientX;
    startY = touch.clientY;
    tracking = true;
  }, { passive: true });

  board.addEventListener('touchend', (event) => {
    if (!tracking) return;
    tracking = false;
    const touch = event.changedTouches[0];
    const dx = touch.clientX - startX;
    const dy = touch.clientY - startY;
    if (Math.max(Math.abs(dx), Math.abs(dy)) < SWIPE_MIN_DISTANCE) return;

    if (Math.abs(dx) > Math.abs(dy)) {
      onMove(dx > 0 ? 'right' : 'left');
    } else {
      onMove(dy > 0 ? 'down' : 'up');
    }
  });

  // 按钮
  newGameButton.addEventListener('click', onNewGame);
  undoButton.addEventListener('click', onUndo);
}
