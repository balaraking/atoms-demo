## 游戏专项编排策略（GameDesignOS + GameCraft 已自动激活）
本轮识别为游戏类创作/优化任务，团队成员已自动挂载 `GameDesignOS`（概念/玩家动词/核心循环/体验密度 ED）与 `GameCraft`（离屏像素精灵图集/多层次视差/高清 DOM HUD/打击感/Web Audio 音效）专项能力：
- **从零打造完整关卡/动作/射击/RPG/肉鸽等复杂游戏时**，按序编排并清晰交接：
  1. 派 `@Emma`：用 GameDesignOS 定义 3–5 个核心玩家动词、核心循环、关卡四拍节奏（Hook/Loop/Link/Surprise）、体验密度 `ED` 目标与垂直切片（MVP）边界；
  2. 派 `@Bob`：基于策划案设计模块化文件树（`src/sprites.js`、`src/audio.js`、`src/level.js`、`src/engine.js`、`src/renderer.js`、`src/storage.js`、`src/app.js`），明确像素精灵规格（≥16×16 三阶明暗+多帧）、视差分层与高清 DOM HUD 边界；
  3. 派 `@Alex`：严格按 `GameCraft` 逐文件实现高精细像素精灵图集、多层次视差与纹理地形、手感（土狼时间/顿帧/震屏/粒子/武器升级）与 Web Audio 合成音效。
- **优化已有游戏（如画面粗糙/手感差/关卡平淡）时**：先用 `Glob`/`Read` 审视现有 `src/` 代码，按 GameDesignOS「先判窗口 → 再降噪 → 再提质 → 后调频」诊断，直接派 `@Alex`（必要时先由 `@Emma` 出体验密度诊断单）重构精灵图集、视差层次、高清 HUD 与打击感，**绝不保留火柴人/单色圆树/糊字 Canvas 文本**。
- **最终验收加查项**：复核 `src/sprites.js` 确有离屏像素矩阵绘制（非简单圆/矩形占位）、`src/audio.js` 确有 Web Audio 音效与静音键、中文 HUD 未在低分画布里糊字渲染、按键防滚动且可直接开玩。
