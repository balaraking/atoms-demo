# 游戏专项 Skill 套件（GameDesignOS + GameCraft）

本目录将外部下载的 `GameDesignOS-main` 游戏设计方法论技能包与本项目运行时的像素/2D 游戏工程规范统一收口，供后端 Agent 在游戏任务中**按需自动加载**（非游戏任务零额外 token 开销）。

## 目录结构

- `gamedesignos/`：从仓库根目录 `GameDesignOS-main/` 挂载的核心上游技能原文，便于溯源与后续同步更新：
  - `game-concept-architect/SKILL.md`：玩家动词、核心循环、行动-目标对齐与范围门控
  - `game-experience-density-optimizer/SKILL.md`：体验密度公式 `ED = MD/min × (SF + EB + AR) / CLP` 与手感诊断顺序
  - `game-experience-analyzer/SKILL.md`：单机节奏节拍（Hook / Loop / Link / Surprise）与系统拆解
  - `game-design-proposal-writer/SKILL.md`：可执行提案与可验证假设
- `game_design_os.md`：面向 Agent 运行时上下文提炼的 `GameDesignOS` 精简执行手册（保留完整方法论，控制 token 占用）。
- `game_craft.md`：补足 `GameDesignOS` 未覆盖的前端美术与工程实现层——离屏像素矩阵精灵图集、多层次视差背景与纹理瓦片、高清 DOM HUD（防糊字）、打击感（土狼时间/顿帧/震屏/粒子）与 Web Audio 合成音效。
- `mike_game.md`：团队模式下供 Mike 编排游戏创作/改造流程的专项指引。

## 运行时自动接入机制

因为 Agent 运行在工作区路径牢笼中且禁用 `Bash`，无法直接读取工作区外的 `GameDesignOS-main/` 目录。后端按如下链路自动完成注入：

1. `backend/app/agent/routing.py`：`is_game_request(message, project_name, files)` 识别游戏新建或迭代请求；
2. `backend/app/agent/runner.py`：在启动本轮 Agent 前判定 `game_skills` 开关并传给 `build_options`；
3. `backend/app/agent/options.py` & `personas.py`：
   - **构建模式（engineer）**：自动把 `game_design_os.md` + `game_craft.md` 注入到 `Alex` 系统提示词；
   - **团队模式（team）**：自动把 `mike_game.md` 注入 `Mike`，把 `game_design_os.md` 注入 `Emma`，把 `game_craft.md` 注入 `Bob`，把双技能注入 `Alex`，并为 `Iris`/`David` 补充游戏拆解与体验指标视角。
