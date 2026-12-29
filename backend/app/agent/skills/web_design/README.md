# 网页与界面设计专项 Skill 套件（UI Design Skill）

本目录将外部下载的 `frontend-design-skill-main`（UX Pilot `ui-design` Skill，Apache-2.0）整合进项目后端的 Agent 技能体系，并在网页/界面类任务中**按需自动注入**（游戏类任务走 `skills/game/`，纯调研/纯数据/幻灯片任务不注入，零多余 token 开销）。

## 目录结构

- `uxpilot_ui_design/`：完整保留上游 `frontend-design-skill-main/skills/ui-design/` 原文及 `LICENSE.txt`、`NOTICE.txt`、`references/implementing.md`（遵循 Apache-2.0 许可要求）。
- `ui_design.md`：适配本项目离线沙箱环境的运行时执行规范。
  - **为什么做运行时适配**：上游 `SKILL.md` 默认依赖外部 **UX Pilot MCP 服务**（`https://mcp.uxpilot.net/mcp` 及外部账号额度），而在本项目后端路径牢笼且未接外部 MCP 的环境下，直接照搬原文会导致 Agent 卡在“请安装 MCP”步骤而无法写代码。
  - `ui_design.md` 完整提炼并强化了其中的核心工程价值（先读代码再定设计简报、CSS 设计令牌、组件复用、真实领域内容、完整交互状态、对比度与无障碍、响应式与视觉自检），让 Agent 在本地沙箱直接稳定产出高质感网页。
- `mike_web_design.md`：团队模式下供 `Mike` 统筹网页/改版项目的编排指引。

## 运行时自动接入机制

1. `backend/app/agent/routing.py`：`is_web_design_request(...)` 在非游戏任务中识别网页、着陆页、控制台、组件与界面改版请求；
2. `backend/app/agent/runner.py`：在非 `slides`、非 `bugfix`、非游戏任务时自动计算 `web_design_skills` 并传给 `build_options`；
3. `backend/app/agent/options.py` & `personas.py`：
   - **构建模式（engineer）**：自动把 `ui_design.md` 注入 `Alex`；
   - **团队模式（team）**：自动把 `mike_web_design.md` 注入 `Mike`，把 `ui_design.md` 注入 `Alex`，并为 `Emma`、`Bob` 分别补充设计简报与设计令牌/组件架构视角。
