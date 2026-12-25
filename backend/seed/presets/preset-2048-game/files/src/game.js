/**
 * game.js — 2048 的纯规则模块。
 *
 * 这里只处理数据，不碰 DOM、不读写存储，方便单独测试和复用。
 * 棋盘用「方块列表」表示：state.tiles = [{ id, value, row, col }, ...]
 * 每次移动都会返回一个全新的 state（不修改旧的），所以「撤销一步」
 * 只需要把上一步的 state 记住即可。
 */

export const SIZE = 4;              // 棋盘 4×4（界面样式也是按 4×4 写的）
export const WINNING_VALUE = 2048;  // 合出这个数字即通关
const SPAWN_FOUR_CHANCE = 0.1;      // 新方块是 4 的概率，其余为 2

let nextId = 1; // 方块的唯一编号，动画靠它认出「同一个方块」

function makeTile(value, row, col) {
  return { id: nextId++, value, row, col };
}

/** 新开一局：空棋盘上随机放两个方块 */
export function createState(rng = Math.random) {
  const empty = {
    size: SIZE,
    tiles: [],
    score: 0,
    moves: 0,
    over: false,       // 没有可走的步了
    won: false,        // 已经合出过 2048
    keepGoing: false,  // 通关后选择了「继续挑战」
  };
  return addRandomTile(addRandomTile(empty, rng), rng);
}

/** 在随机一个空格放入 2（90%）或 4（10%）；没有空格时原样返回 */
export function addRandomTile(state, rng = Math.random) {
  const empties = [];
  const grid = toGrid(state);
  for (let row = 0; row < state.size; row++) {
    for (let col = 0; col < state.size; col++) {
      if (!grid[row][col]) empties.push([row, col]);
    }
  }
  if (empties.length === 0) return state;

  const [row, col] = empties[Math.floor(rng() * empties.length)];
  const value = rng() < SPAWN_FOUR_CHANCE ? 4 : 2;
  return { ...state, tiles: [...state.tiles, makeTile(value, row, col)] };
}

/** 把方块列表放进二维数组，方便按行列查找 */
function toGrid(state) {
  const grid = Array.from({ length: state.size }, () => Array(state.size).fill(null));
  for (const tile of state.tiles) grid[tile.row][tile.col] = tile;
  return grid;
}

/**
 * 返回每一行（或列）的坐标，顺序为「目标边在前」。
 * 例如向左移动时，第一行是 [[0,0],[0,1],[0,2],[0,3]]。
 */
function lines(direction) {
  const n = SIZE;
  const result = [];
  for (let i = 0; i < n; i++) {
    const line = [];
    for (let j = 0; j < n; j++) {
      if (direction === 'left')  line.push([i, j]);
      if (direction === 'right') line.push([i, n - 1 - j]);
      if (direction === 'up')    line.push([j, i]);
      if (direction === 'down')  line.push([n - 1 - j, i]);
    }
    result.push(line);
  }
  return result;
}

/**
 * 走一步：滑动 + 合并；若棋盘有变化，再生成新方块、加分、判断结束。
 * 返回 { state, moved, gained, merges }
 *   moved   这一步是否改变了棋盘（没改变则不计步数、不生成新方块）
 *   gained  这一步得到的分数
 *   merges  发生的合并 [{ into: 保留的方块 id, from: 被吞掉的方块 id, value: 合并后的数字 }]
 */
export function move(prev, direction, rng = Math.random) {
  const grid = toGrid(prev);
  const tiles = [];
  const merges = [];
  let gained = 0;
  let moved = false;

  for (const line of lines(direction)) {
    // 1. 取出这一排里的方块（按靠近目标边的顺序）
    const incoming = line.map(([row, col]) => grid[row][col]).filter(Boolean);

    // 2. 依次落位：数字相同且前一个方块本轮还没合并过，就合并成一个
    const settled = [];
    for (const tile of incoming) {
      const last = settled[settled.length - 1];
      if (last && last.value === tile.value && !last.merged) {
        last.value *= 2;
        last.merged = true;
        gained += last.value;
        merges.push({ into: last.id, from: tile.id, value: last.value });
      } else {
        settled.push({ ...tile, merged: false });
      }
    }

    // 3. 从目标边开始依次放回坐标
    settled.forEach((tile, index) => {
      const [row, col] = line[index];
      if (tile.row !== row || tile.col !== col || tile.merged) moved = true;
      delete tile.merged;
      tiles.push({ ...tile, row, col });
    });
  }

  // 什么都不变：不算一步
  if (!moved) return { state: prev, moved: false, gained: 0, merges: [] };

  let state = { ...prev, tiles, score: prev.score + gained, moves: prev.moves + 1 };
  state = addRandomTile(state, rng);
  if (!prev.won && merges.some((m) => m.value >= WINNING_VALUE)) {
    state = { ...state, won: true };
  }
  if (!hasMoves(state)) state = { ...state, over: true };
  return { state, moved: true, gained, merges };
}

/** 通关后点击「继续挑战」：之后不再弹出通关遮罩 */
export function continueAfterWin(state) {
  return { ...state, keepGoing: true };
}

/** 是否还有合法走法：有空格，或任意相邻的两个方块数字相同 */
export function hasMoves(state) {
  const grid = toGrid(state);
  for (let row = 0; row < state.size; row++) {
    for (let col = 0; col < state.size; col++) {
      const tile = grid[row][col];
      if (!tile) return true;
      const right = col + 1 < state.size ? grid[row][col + 1] : null;
      const below = row + 1 < state.size ? grid[row + 1][col] : null;
      if (right && right.value === tile.value) return true;
      if (below && below.value === tile.value) return true;
    }
  }
  return false;
}
