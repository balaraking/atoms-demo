# 2048 小游戏

零依赖的 2048：纯 HTML / CSS / JavaScript（ES modules），不需要安装、不需要构建。

## 如何运行

直接用浏览器打开 `index.html` 即可。
如果浏览器因为安全策略拒绝加载 `src/` 下的模块，就在本目录起一个静态服务器：

```bash
python3 -m http.server 8000
# 然后访问 http://localhost:8000
```

操作方式：方向键或 WASD 移动，手机上在棋盘内滑动，`NEW GAME` 重开一局，`撤销一步` 可以退回上一步。

## 文件结构

```
index.html          页面骨架：左侧标题 / 计分卡 / 按钮，右侧棋盘
styles/base.css     页面背景、纸质感面板、计分卡、按钮（配色和尺寸的变量都在这里）
styles/board.css    棋盘、空格子、各方块的颜色、滑动 / 弹出动画、结束与通关遮罩
src/game.js         纯游戏规则：移动、合并、生成新方块、判断结束（不碰 DOM）
src/storage.js      最高分的本地保存（存储不可用时自动退回到内存）
src/renderer.js     把棋局画到页面上，并播放动画
src/controls.js     键盘、触屏、按钮等输入的绑定
src/main.js         入口：把上面几个模块串起来
```

## 想改点什么

| 想改的内容 | 去哪里改 |
| --- | --- |
| 页面 / 面板配色、棋盘大小 | `styles/base.css` 顶部的 `:root` 变量（`--cream`、`--lime`、`--board` 等） |
| 方块颜色 | `styles/board.css` 中 `.tile[data-value="…"]` 那一段 |
| 滑动、弹出动画的速度 | `styles/board.css` 里的 `transition` / `animation` 时长，以及 `src/renderer.js` 顶部的 `SLIDE_MS`（两者保持一致） |
| 出现 4 的概率、通关数字 | `src/game.js` 顶部的常量 |
| 最高分保存的键名 | `src/storage.js` 顶部的 `KEY` |
| 增加一种按键 | `src/controls.js` 顶部的 `KEY_TO_DIRECTION` |

## 说明

- 页面可能运行在沙盒 iframe 中，此时浏览器的 `localStorage` 不可访问。`src/storage.js` 对此做了保护：存储不可用时最高分只保存在内存里，游戏功能不受影响。
- 游戏规则全部在 `src/game.js` 中，每次移动都会返回一个新的 state，方便单独测试或做撤销。
