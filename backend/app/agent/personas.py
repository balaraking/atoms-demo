"""8 位角色人设、独立 Skill 文档加载器与 Team 子代理定义（设计 §9/§11）。

8 位 Agent 角色（目录上各自维护独立 Markdown Skill，运行时由后端直接拼装进对应
AgentDefinition.prompt，零额外工具轮次、不污染项目工作区、严格遵守路径牢笼）：
- Mike（主控，团队负责人，Team 模式系统提示，动态路由其余 7 位专家）
- Emma（产品经理）
- Bob（架构师）
- Alex（工程师，Engineer 模式系统提示 + 唯一写文件执行者）
- David（数据分析师）
- Sarah（SEO 专家）
- Adrian（广告专家）
- Iris（深度研究员）
"""

from __future__ import annotations

from functools import lru_cache
from pathlib import Path
from typing import TypedDict

from claude_agent_sdk import AgentDefinition

SKILLS_DIR = Path(__file__).resolve().parent / "skills"
GAME_SKILLS_DIR = SKILLS_DIR / "game"
WEB_DESIGN_SKILLS_DIR = SKILLS_DIR / "web_design"
_SHARED_CONTRACT_PLACEHOLDER = "{{SHARED_CONTRACT}}"


class AgentCatalogEntry(TypedDict):
    id: str
    name: str
    role: str
    summary: str
    skill: str
    tools: list[str]


@lru_cache(maxsize=None)
def _read_skill_raw(skill_name: str) -> str:
    path = SKILLS_DIR / f"{skill_name}.md"
    return path.read_text(encoding="utf-8").strip()


@lru_cache(maxsize=None)
def load_skill_prompt(skill_name: str) -> str:
    """读取指定角色的独立 Skill Markdown，并展开共享输出契约片段。"""
    text = _read_skill_raw(skill_name)
    if _SHARED_CONTRACT_PLACEHOLDER in text:
        shared = _read_skill_raw("_shared_contract")
        text = text.replace(_SHARED_CONTRACT_PLACEHOLDER, shared)
    return text.strip()


@lru_cache(maxsize=None)
def load_game_skill(skill_name: str) -> str:
    """读取 `skills/game/` 下的游戏专项 Skill Markdown（GameDesignOS / GameCraft）。"""
    path = GAME_SKILLS_DIR / f"{skill_name}.md"
    return path.read_text(encoding="utf-8").strip()


@lru_cache(maxsize=None)
def load_web_design_skill(skill_name: str) -> str:
    """读取 `skills/web_design/` 下的网页设计专项 Skill Markdown（UI Design Skill）。"""
    path = WEB_DESIGN_SKILLS_DIR / f"{skill_name}.md"
    return path.read_text(encoding="utf-8").strip()


# 8 位官方角色清单（含主控 Mike 与 7 位 Team 子代理）
AGENTS_CATALOG: tuple[AgentCatalogEntry, ...] = (
    {
        "id": "mike",
        "name": "Mike",
        "role": "团队负责人",
        "summary": "拆解需求、制订计划、分配任务，协调多位成员一起完成项目。",
        "skill": "mike",
        "tools": ["Read", "Glob", "Grep", "Agent"],
    },
    {
        "id": "emma",
        "name": "Emma",
        "role": "产品经理",
        "summary": "明确产品给谁用、用户怎么操作、哪些功能优先做，撰写产品需求文档（PRD）。",
        "skill": "emma",
        "tools": ["Read", "Glob"],
    },
    {
        "id": "bob",
        "name": "Bob",
        "role": "架构师",
        "summary": "设计系统结构和数据模型，评估如何接入外部服务、有哪些技术限制。",
        "skill": "bob",
        "tools": ["Read", "Glob", "Grep"],
    },
    {
        "id": "alex",
        "name": "Alex",
        "role": "工程师",
        "summary": "开发网站、应用和游戏，修改功能、修复问题并测试。",
        "skill": "alex",
        "tools": ["Read", "Write", "Edit", "Glob", "Grep"],
    },
    {
        "id": "david",
        "name": "David",
        "role": "数据分析师",
        "summary": "分析文件和数据，解读关键指标和变化趋势。",
        "skill": "david",
        "tools": ["Read", "Glob", "Grep"],
    },
    {
        "id": "sarah",
        "name": "Sarah",
        "role": "SEO 专家",
        "summary": "分析网站在搜索中的表现，找出值得优先优化的页面和内容。",
        "skill": "sarah",
        "tools": ["Read", "Glob", "Grep"],
    },
    {
        "id": "adrian",
        "name": "Adrian",
        "role": "广告专家",
        "summary": "为已发布的网站准备 Google Ads 广告，分析投放效果。",
        "skill": "adrian",
        "tools": ["Read", "Glob", "Grep"],
    },
    {
        "id": "iris",
        "name": "Iris",
        "role": "深度研究员",
        "summary": "深入调研市场、竞品、目标受众或技术问题。",
        "skill": "iris",
        "tools": ["Read", "Glob", "Grep"],
    },
)

ALEX_PROMPT = load_skill_prompt("alex")
MIKE_PROMPT = load_skill_prompt("mike")
SLIDES_PROMPT = load_skill_prompt("slides")

GAME_DESIGN_OS_PROMPT = load_game_skill("game_design_os")
GAME_CRAFT_PROMPT = load_game_skill("game_craft")
MIKE_GAME_PROMPT = load_game_skill("mike_game")

UI_DESIGN_PROMPT = load_web_design_skill("ui_design")
MIKE_WEB_DESIGN_PROMPT = load_web_design_skill("mike_web_design")

_IRIS_GAME_LENS = """\
## GameDesignOS 竞品拆解视角（游戏专项）
分析经典或竞品游戏时，按 `GameDesignOS` 拆解：核心玩家动词、核心循环闭环、四拍节奏（Hook / Loop / Link / Surprise）、可迁移机制与受众/技术迁移边界，拒绝停留在表面美术或泛泛夸赞。"""

_DAVID_GAME_LENS = """\
## GameDesignOS 体验密度指标视角（游戏专项）
分析游戏数据时，结合体验密度 `ED = MD/min × (SF + EB + AR) / CLP`，重点关注关卡通过率、死亡热区、决策间隔、难度曲线与留存漏斗，并给出可验证的调参建议。"""

_EMMA_UI_DESIGN_LENS = """\
## UI Design Skill 设计简报视角（网页专项）
撰写产品/页面需求时先读工作区现状，补充简明设计简报：目标受众、核心页面/区块清单、真实领域文案（禁用 Lorem ipsum）、已有品牌色/字体延续原则，以及页面必须覆盖的加载/空态/错误态。"""

_BOB_UI_DESIGN_LENS = """\
## UI Design Skill 令牌与组件架构视角（网页专项）
规划前端架构时，明确集中式 CSS 设计令牌文件（色彩、文字层级、间距、圆角与阴影变量）、可复用组件/样式类划分、桌面与移动端响应式断点，以及本地资源/内联 SVG 规范（严禁外链失效图床）。"""

_SUBAGENT_DESCRIPTIONS: dict[str, str] = {
    "emma": (
        "产品经理。明确目标用户、核心操作流程、MVP 与功能优先级，撰写结构化 PRD。"
        "只输出文档，不写代码。"
    ),
    "bob": (
        "架构师。设计系统结构、文件树、模块边界与数据模型，评估外部服务接入与技术限制。"
        "只输出设计方案，不写文件。"
    ),
    "alex": (
        "工程师。开发网站、应用和游戏，修改功能、修复问题并完成代码自检。"
        "唯一的写文件执行者。"
    ),
    "david": (
        "数据分析师。分析工作区中的数据文件，解读关键指标、变化趋势与异常，给出可视化建议。"
        "只输出分析报告，不写代码。"
    ),
    "sarah": (
        "SEO 专家。审计网站页面结构、Meta/语义标签、结构化数据与内容表现，产出高优 SEO 整改清单。"
        "只输出审计建议，不写文件。"
    ),
    "adrian": (
        "广告专家。为已构建的网站设计 Google Ads 广告结构、关键词、RSA 文案与着陆页转化建议，分析投放效果。"
        "只输出广告与优化方案，不写文件。"
    ),
    "iris": (
        "深度研究员。深入调研市场格局、竞品特点、目标受众痛点或技术选型问题，输出结构化研究简报。"
        "只输出研究结论，不写文件。"
    ),
}

TEAM_AGENTS: dict[str, AgentDefinition] = {
    entry["id"]: AgentDefinition(
        description=_SUBAGENT_DESCRIPTIONS[entry["id"]],
        prompt=load_skill_prompt(entry["skill"]),
        tools=list(entry["tools"]),
    )
    for entry in AGENTS_CATALOG
    if entry["id"] != "mike"
}

_GAME_TEAM_ADDONS: dict[str, tuple[str, ...]] = {
    "emma": (GAME_DESIGN_OS_PROMPT,),
    "bob": (GAME_CRAFT_PROMPT,),
    "alex": (GAME_DESIGN_OS_PROMPT, GAME_CRAFT_PROMPT),
    "iris": (_IRIS_GAME_LENS,),
    "david": (_DAVID_GAME_LENS,),
}

_WEB_DESIGN_TEAM_ADDONS: dict[str, tuple[str, ...]] = {
    "emma": (_EMMA_UI_DESIGN_LENS,),
    "bob": (_BOB_UI_DESIGN_LENS,),
    "alex": (UI_DESIGN_PROMPT,),
}


def get_system_prompt(
    mode: str,
    *,
    game_skills: bool = False,
    web_design_skills: bool = False,
) -> str:
    """按运行模式返回系统提示词；按需挂载 GameDesignOS/GameCraft 或 UI Design Skill。"""
    if mode == "slides":
        return SLIDES_PROMPT
    if mode == "team":
        parts = [MIKE_PROMPT]
        if game_skills:
            parts.append(MIKE_GAME_PROMPT)
        elif web_design_skills:
            parts.append(MIKE_WEB_DESIGN_PROMPT)
        return "\n\n".join(parts)
    parts = [ALEX_PROMPT]
    if game_skills:
        parts.extend((GAME_DESIGN_OS_PROMPT, GAME_CRAFT_PROMPT))
    elif web_design_skills:
        parts.append(UI_DESIGN_PROMPT)
    return "\n\n".join(parts)


def get_team_agents(
    *,
    game_skills: bool = False,
    web_design_skills: bool = False,
) -> dict[str, AgentDefinition]:
    """返回 Team 模式子代理映射；按需为对应专家拼装游戏或网页设计专项 Skill。"""
    addon_map = (
        _GAME_TEAM_ADDONS
        if game_skills
        else (_WEB_DESIGN_TEAM_ADDONS if web_design_skills else None)
    )
    if not addon_map:
        return dict(TEAM_AGENTS)
    augmented: dict[str, AgentDefinition] = {}
    for agent_id, base in TEAM_AGENTS.items():
        addons = addon_map.get(agent_id)
        if not addons:
            augmented[agent_id] = base
            continue
        augmented[agent_id] = AgentDefinition(
            description=base.description,
            prompt="\n\n".join((base.prompt, *addons)),
            tools=list(base.tools or []),
        )
    return augmented


BUGFIX_PROMPT_SUFFIX = """\
## 修复模式
现在进入最小改动修复流程：
- 只修复报告的运行时错误，不重写整个应用、不动无关文件。
- 优先定位报错文件与行号，做最小补丁。
- 修完用 Read 复查改动处的上下文与引用是否自洽。"""
