# 游戏专项 Skill 套件（GameDesignOS + GameCraft + Pixel Asset Master）

本目录将外部下载的 `GameDesignOS-main` 游戏设计方法论技能包、`pixel-asset-master-skills-main` 像素游戏素材生成技能包，以及本项目运行时的像素/2D 游戏工程规范统一收口，供后端 Agent 在游戏或像素素材任务中**按需自动加载**（非游戏任务零额外 token 开销）。

## 目录结构

- `gamedesignos/`：从仓库根目录 `GameDesignOS-main/` 挂载的核心上游技能原文，便于溯源与后续同步更新：
  - `game-concept-architect/SKILL.md`：玩家动词、核心循环、行动-目标对齐与范围门控
  - `game-experience-density-optimizer/SKILL.md`：体验密度公式 `ED = MD/min × (SF + EB + AR) / CLP` 与手感诊断顺序
  - `game-experience-analyzer/SKILL.md`：单机节奏节拍（Hook / Loop / Link / Surprise）与系统拆解
  - `game-design-proposal-writer/SKILL.md`：可执行提案与可验证假设
- `pixel_asset_master/`：从 `pixel-asset-master-skills-main/` 挂载的上游像素素材生成技能原文与结构化数据：
  - `SKILL.md` & `references/`（`shared-standards.md`、`strategist.md`、`executor-pixel.md`）：像素画禁忌黑名单、风格与尺寸体系、无缝瓦片 9 项标准与动画规范
  - `templates/palettes/palettes_index.json`：8 套内置像素调色板（`PICO-8`、`DB32`、`Endesga 32`、`Resurrect 64`、`Sweetie 16`、`Ink 5`、`Nuclear Blaze 8`、`Mushi 8`），运行时直接读取并注入精确 HEX 色表
  - `templates/sizes/sizes_index.json`、`templates/sprites/sprites_index.json`、`workflows/`：尺寸/精灵模板与批量动画工作流参考
- `game_design_os.md`：面向 Agent 运行时上下文提炼的 `GameDesignOS` 精简执行手册（保留完整方法论，控制 token 占用）。
- `game_craft.md`：补足 `GameDesignOS` 未覆盖的前端美术与工程实现层——离屏像素矩阵精灵图集、多层次视差背景与纹理瓦片、高清 DOM HUD（防糊字）、打击感（土狼时间/顿帧/震屏/粒子）与 Web Audio 合成音效。
- `pixel_asset_master.md`：适配 Atoms 沙箱（禁用 `Bash`/Python CLI）的像素素材与无缝瓦片精简执行手册，覆盖锁定调色板、2-Octave 周期无缝噪声瓦片、多帧精灵动画规范，以及面向独立素材请求的交互式 Pixel Asset Studio（支持 PNG/`manifest.json` 浏览器端导出）。
- `mike_game.md`：团队模式下供 Mike 编排游戏创作、改造与独立像素素材生成流程的专项指引。

## 运行时自动接入机制

因为 Agent 运行在工作区路径牢笼中且禁用 `Bash`，无法直接读取工作区外的技能源码目录，也无法执行上游 Python CLI 脚本。后端按如下链路自动完成注入：

1. `backend/app/agent/routing.py`：`is_game_request(message, project_name, files)` 识别游戏开发、画质优化与像素素材/精灵表/瓦片集请求；`resolve_pixel_palette(message, project_name)` 自动从 8 套内置像素调色板中匹配最合适的调色板（默认 `DB32`）；
2. `backend/app/agent/runner.py`：在启动本轮 Agent 前判定 `game_skills` 与 `pixel_palette`，传入 `build_options` 并写入 `RUN_STARTED` 元数据；
3. `backend/app/agent/options.py` & `personas.py`：
   - **构建模式（engineer）**：自动把 `game_design_os.md` + `game_craft.md` + `pixel_asset_master.md` + 当前匹配调色板的精确 HEX 色表注入 `Alex` 系统提示词；
   - **团队模式（team）**：自动把 `mike_game.md` 注入 `Mike`，把 `game_design_os.md` 注入 `Emma`，把 `game_craft.md` + `pixel_asset_master.md` + 调色板色表注入 `Bob`，把全套游戏与像素素材规范及调色板色表注入 `Alex`，并为 `Iris`/`David` 补充游戏拆解与体验指标视角。
