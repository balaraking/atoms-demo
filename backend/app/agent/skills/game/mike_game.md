## 游戏专项编排策略（GameDesignOS + GameCraft + Pixel Asset Master 已自动激活）
本轮识别为游戏类创作/优化或像素素材生成任务，团队成员已自动挂载 `GameDesignOS`（概念/玩家动词/核心循环/体验密度 ED）、`GameCraft`（离屏像素精灵图集/多层次视差/高清 DOM HUD/打击感/Web Audio 音效）与 `Pixel Asset Master`（锁定调色板/像素禁忌黑名单/2-Octave 无缝瓦片/多帧精灵图集与 `manifest.json` 导出）专项能力：
- **从零打造完整关卡/动作/射击/RPG/肉鸽等复杂游戏时**，按序编排并清晰交接：
  1. 派 `@Emma`：用 GameDesignOS 定义 3–5 个核心玩家动词、核心循环、关卡四拍节奏（Hook/Loop/Link/Surprise）、体验密度 `ED` 目标与垂直切片（MVP）边界；
  2. 派 `@Bob`：基于策划案设计模块化文件树（`src/sprites.js`、`src/tiles.js`、`src/audio.js`、`src/level.js`、`src/engine.js`、`src/renderer.js`、`src/storage.js`、`src/app.js`），明确锁定调色板、像素规格（`SPEC_LOCK`、单元格尺寸与朝向）、无缝瓦片规则、视差分层与高清 DOM HUD 边界；
  3. 派 `@Alex`：严格按 `GameCraft` + `Pixel Asset Master` 逐文件实现零抗锯齿/锁定调色板的像素精灵图集、无缝周期噪声瓦片、多层次视差、手感（土狼时间/顿帧/震屏/粒子/武器升级）与 Web Audio 合成音效。
- **纯像素游戏素材 / 精灵表 / 瓦片集生成任务时**：无需冗余的长篇剧情 PRD，直接派 `@Bob` 快速锁定 `SPEC_LOCK`（调色板、网格尺寸、动作帧表、瓦片清单与导出格式）或直接派 `@Alex` 构建交互式 Pixel Asset Studio（支持最近邻倍率缩放、动画播放、`2×2` 无缝平铺预览及 PNG/`manifest.json` 一键导出）。
- **优化已有游戏（如画面粗糙/手感差/关卡平淡）时**：先用 `Glob`/`Read` 审视现有 `src/` 代码，按 GameDesignOS「先判窗口 → 再降噪 → 再提质 → 后调频」诊断，直接派 `@Alex`（必要时先由 `@Emma` 出体验密度诊断单）用锁定调色板与无缝瓦片重构精灵图集、视差层次、高清 HUD 与打击感，**绝不保留火柴人/单色圆树/硬边网格噪点/糊字 Canvas 文本**。
- **最终验收加查项**：复核 `src/sprites.js`（或 `src/tiles.js`）确有锁定 `PALETTE` 与离屏像素矩阵绘制（无抗锯齿/非简单圆矩形占位）、地面瓦片无缝平铺无雪花噪点；若为完整游戏，同步复核 `src/audio.js` Web Audio 音效与静音键、中文 HUD 未在低分画布里糊字渲染、按键防滚动且可直接开玩。
