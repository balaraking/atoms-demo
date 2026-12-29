# 幻灯片视觉与叙事专项 Skill 套件（Codex PPT Skill）

本目录将外部下载的 `codex-ppt-skill-main`（`ningzimu/codex-ppt-skill`，MIT 许可）整合进项目后端的幻灯片 Agent 技能体系，并在幻灯片模式（`slides`）下**按需自动匹配风格并注入**（非幻灯片模式及 `bugfix` 模式不注入，零多余 token 开销）。

## 目录结构

- `codex_ppt/`：完整保留上游 `codex-ppt-skill-main/skills/codex-ppt/` 原文、12 套内置风格参考（`references/*.md`）、文档（`docs/`）、子代理模板（`prompts/`）、独立 Python 脚本（`scripts/`）及 `LICENSE`（遵循 MIT 许可）。
- `codex_ppt_design.md`：适配本项目离线沙箱环境的运行时执行规范。
  - **为什么做运行时适配**：上游 `SKILL.md` 默认依赖外部生图模型与 Bash CLI（`scripts/image_gen.py`、`scripts/assemble_ppt.py`、`OPENAI_API_KEY`），而本项目后端安全沙箱禁用了 `Bash / WebFetch / WebSearch`，幻灯片由浏览器实时预览并通过前端分层引擎导出高保真可编辑 `.pptx`。直接照搬原文会导致 Agent 尝试执行命令行或拒绝编写 `index.html`。
  - `codex_ppt_design.md` 完整吸收并落地了其中的核心演示设计方法论（12 套风格体系色彩/字体/版式映射、统一视觉身份 + 按页角色变化构图、反套模板与反密集文字墙、视觉自检清单、以及演讲者级 `speech.md` 逐页讲稿规范），同时与本项目高保真可编辑 PPTX 导出完全协同。

## 12 套内置视觉风格（自动匹配）

运行时由 `backend/app/agent/routing.py` 中的 `resolve_slides_style(...)` 根据用户显式点名或演示主题自动匹配最契合的 1 套风格，并仅将该套风格的完整设计简报（来自 `codex_ppt/references/{风格名}.md`）注入提示词，避免一次塞入全部 12 套导致 token 浪费：

1. `麦肯锡风格`（商业咨询、战略规划、矩阵与商业隐喻）
2. `清爽专业风`（工作总结、技术分享、项目复盘、晋升述职）
3. `数据仪表盘风`（数据分析、业绩 KPI、BI 运营看板）
4. `科研答辩风`（科研立项、基金/论文答辩、实验证据汇报）
5. `创意杂志风`（品牌发布、创意提案、作品集与强视觉张力）
6. `电子墨水杂志风`（深度演讲、思想评论、极简黑墨纸感）
7. `党政红风格`（政务汇报、党建专题、国企/事业单位总结）
8. `教学课件风`（高校课程、技术培训、概念拆解与知识体系）
9. `手绘技术解释风`（系统架构、原理科普、低压力图解）
10. `手绘白板风`（头脑风暴、工作坊、流程推演）
11. `复古扁平插画风`（城市旅游、品牌故事、文化叙事）
12. `温暖手工风`（教育公益、生活方式、社区与温度叙事）

## 运行时自动接入机制

1. `backend/app/agent/routing.py`：`resolve_slides_style(message, project_name=...)` 识别显式风格指定或主题场景；
2. `backend/app/agent/personas.py`：动态读取 `codex_ppt_design.md` 与命中风格的 `codex_ppt/references/*.md` JSON Brief，拼装进 `slides` 系统提示词；
3. `backend/app/agent/options.py` & `runner.py`：在 `mode == "slides"` 且非 `bugfix` 时自动挂载，并在 `RUN_STARTED` 帧记录 `slidesSkills` 与 `slidesStyle`；
4. `frontend/src/slides/pptxLayout.ts`、`SlidesWorkbench.vue` & `exportPptx.ts`：自动解析工作区里的 `speech.md`（`## Slide N` 格式），无缝填充演讲者备注栏并同步写入导出的 `.pptx` 演讲者备注中。
