"""模式自动路由：当用户在「构建（engineer）」模式下提出复杂/多角色需求时，自动升级为「团队模式（team）」。

设计原则：
- 纯函数、零额外 LLM 延迟、确定性可单测；
- 绝不干扰 ``slides``（幻灯片模式）与 ``bugfix=True``（最小改动修错走快路径）；
- 简单直接的单点开发需求（如"做一个番茄钟"、"改一下按钮颜色"、"做个 4x4 数字合并游戏"）
  仍留在 ``engineer`` 由 Alex 直接动手，避免杀鸡用牛刀；
- 遇到明确 ``@角色`` 点名、跨职能/架构/调研/PRD/SEO/广告/数据分析需求，或明显的多模块平台级
  复杂诉求时，自动切换为 ``team``，由 Mike 统筹拆解并分派给对应成员协作对话完成。
"""

from __future__ import annotations

import re
from typing import Literal

Mode = Literal["engineer", "team", "slides"]

# 除 alex 之外的团队角色被 @点名，必然需要团队模式协作
_TEAM_MENTION_RE = re.compile(
    r"(?:^|[\s,，。；;、：:（(【\[])@(mike|emma|bob|david|sarah|adrian|iris)\b",
    re.IGNORECASE,
)

# 明确需要其他专家角色或跨职能协作的关键词
_SPECIALIST_SIGNALS: tuple[tuple[str, tuple[str, ...]], ...] = (
    (
        "产品与需求规划",
        ("prd", "需求文档", "产品规划", "产品方案", "用户旅程", "mvp 范围", "mvp范围", "优先级排序"),
    ),
    (
        "系统架构设计",
        (
            "什么架构",
            "架构实现",
            "架构设计",
            "系统架构",
            "技术架构",
            "整体架构",
            "技术方案",
            "技术选型",
            "数据模型设计",
            "模块划分",
            "architecture",
        ),
    ),
    (
        "市场与竞品调研",
        ("竞品调研", "竞品分析", "市场调研", "行业调研", "深度调研", "深度研究", "受众痛点", "竞品对比"),
    ),
    (
        "SEO 与增长投放",
        ("seo", "搜索引擎优化", "google ads", "谷歌广告", "广告投放", "关键词策略", "着陆页转化", "投放方案"),
    ),
    (
        "数据分析",
        ("数据分析", "指标分析", "漏斗分析", "留存分析", "趋势分析", "转化率分析"),
    ),
    (
        "团队分工协作",
        ("团队协作", "团队分工", "多人配合", "团队一起", "让团队", "团队模式", "分角色", "各角色"),
    ),
    (
        "游戏策划与体验设计",
        ("游戏策划", "关卡设计", "核心循环", "体验密度", "gamedesignos"),
    ),
)

# 平台级 / 多模块复杂系统的特征信号（命中 >= 2 条，或长文本 + 命中 >= 1 条即升级）
_COMPLEXITY_KEYWORDS: tuple[str, ...] = (
    "平台",
    "工作台",
    "管理系统",
    "后台系统",
    "全栈",
    "多模块",
    "多角色",
    "权限管理",
    "权限控制",
    "工作流",
    "版本回滚",
    "隔离预览",
    "多租户",
    "商业化",
    "saas",
    "从零规划",
    "完整方案",
    "完整系统",
    "端到端",
    "对话生成应用",
    "开发平台",
    "协作平台",
    "电商系统",
    "crm",
    "erp",
    "cms",
)

# 结构化多条需求清单（至少 3 条编号/项目符号条目）
_LIST_ITEM_RE = re.compile(r"(?m)^\s*(?:\d+[.、)）]|[-*•])\s+\S")

# 游戏专项技能自动识别关键词（命中后自动加载 GameDesignOS + GameCraft + Pixel Asset Master，非游戏项目零额外开销）
_GAME_ZH_KEYWORDS: tuple[str, ...] = (
    "游戏",
    "小游戏",
    "魂斗罗",
    "马里奥",
    "超级玛丽",
    "合金弹头",
    "俄罗斯方块",
    "贪吃蛇",
    "打砖块",
    "扫雷",
    "推箱子",
    "五子棋",
    "象棋",
    "围棋",
    "消消乐",
    "连连看",
    "数字合并",
    "像素风",
    "街机",
    "横版",
    "闯关",
    "平台跳跃",
    "射击",
    "弹幕",
    "塔防",
    "肉鸽",
    "格斗",
    "跑酷",
    "赛车",
    "卡牌",
    "关卡",
    "第一关",
    "打怪",
    "血条",
    "打击感",
    "体验密度",
    "玩家动词",
    "核心循环",
    "精灵图",
    "精灵表",
    "图集",
    "帧动画",
    "像素画",
    "像素画风",
    "像素素材",
    "游戏素材",
    "像素角色",
    "像素人物",
    "瓦片",
    "瓷砖贴图",
    "武器升级",
    "棋盘",
)

_GAME_EN_RE = re.compile(
    r"\b(?:"
    r"game|games|gameplay|minigame|gamedesignos|pixel-asset-master|"
    r"contra|mario|tetris|snake|pong|breakout|pacman|flappy|2048|"
    r"roguelike|roguelite|rpg|platformer|shooter|arcade|metroidvania|"
    r"boss|sprite|sprites|spritesheet|sprite\s*sheet|tilemap|tileset|autotile|hitstop|hitbox|"
    r"tower\s*defense|bullet\s*hell|side\s*scroller|pixel\s*art|pixel\s*asset|"
    r"pico-?8|db32|endesga|resurrect\s*64|sweetie\s*16"
    r")\b",
    re.IGNORECASE,
)

_GAME_FILE_NAMES: frozenset[str] = frozenset(
    {
        "sprites.js",
        "sprite.js",
        "sprites.ts",
        "tiles.js",
        "tiles.ts",
        "tileset.js",
        "tileset.ts",
        "level.js",
        "levels.js",
        "level.ts",
        "game.js",
        "game.ts",
        "tilemap.js",
        "enemies.js",
        "weapons.js",
    }
)


def is_game_request(
    message: str,
    *,
    project_name: str = "",
    files: list[str] | None = None,
) -> bool:
    """判断本轮任务是否为游戏开发或游戏迭代，用于按需注入 GameDesignOS + GameCraft 技能。"""
    combined = f"{project_name or ''}\n{message or ''}".strip()
    if combined:
        lower = combined.lower()
        if any(kw in lower for kw in _GAME_ZH_KEYWORDS):
            return True
        if _GAME_EN_RE.search(combined):
            return True

    if files:
        for path in files:
            base = path.rsplit("/", 1)[-1].lower()
            if base in _GAME_FILE_NAMES:
                return True
    return False


# 像素美术 / 精灵图 / 瓦片集专项技能识别（仅在明确像素风或复古精灵类游戏时注入，避免普通 2048/益智/卡牌游戏被无关规则拖慢思考）
_PIXEL_ART_ZH_KEYWORDS: tuple[str, ...] = (
    "像素",
    "像素风",
    "像素画",
    "像素画风",
    "像素素材",
    "像素角色",
    "像素人物",
    "精灵图",
    "精灵表",
    "图集",
    "帧动画",
    "瓦片",
    "瓷砖贴图",
    "红白机",
    "fc风",
    "nes风",
    "魂斗罗",
    "马里奥",
    "超级玛丽",
    "合金弹头",
    "星露谷",
    "水墨像素",
)

_PIXEL_ART_EN_RE = re.compile(
    r"\b(?:"
    r"pixel[-_\s]*art|pixel[-_\s]*asset|pixel-asset-master|pixelated|"
    r"8-?bit|16-?bit|nes|snes|retro\s+sprite|"
    r"sprite|sprites|spritesheet|sprite\s*sheet|tilemap|tileset|autotile|"
    r"contra|mario|pico-?8|db32|dawnbringer|endesga|resurrect\s*64|sweetie\s*16|ink\s*5|nuclear\s*blaze|mushi\s*8"
    r")\b",
    re.IGNORECASE,
)

_PIXEL_ART_FILE_NAMES: frozenset[str] = frozenset(
    {
        "sprites.js",
        "sprite.js",
        "sprites.ts",
        "tiles.js",
        "tiles.ts",
        "tileset.js",
        "tileset.ts",
        "tilemap.js",
        "tilemap.ts",
    }
)


def is_pixel_art_request(
    message: str,
    *,
    project_name: str = "",
    files: list[str] | None = None,
) -> bool:
    """判断本轮游戏任务是否需要像素美术 / 精灵图 / 瓦片集专项技能（Pixel Asset Master）。"""
    combined = f"{project_name or ''}\n{message or ''}".strip()
    if combined:
        lower = combined.lower()
        if any(kw in lower for kw in _PIXEL_ART_ZH_KEYWORDS):
            return True
        if _PIXEL_ART_EN_RE.search(combined):
            return True

    if files:
        for path in files:
            base = path.rsplit("/", 1)[-1].lower()
            if base in _PIXEL_ART_FILE_NAMES:
                return True
    return False


# 网页与界面设计专项技能识别（仅在非游戏任务中按需挂载 UI Design Skill）
_WEB_DESIGN_ZH_KEYWORDS: tuple[str, ...] = (
    "网页",
    "网站",
    "官网",
    "首页",
    "着陆页",
    "落地页",
    "界面",
    "页面",
    "前端",
    "配色",
    "排版",
    "布局",
    "视觉",
    "改版",
    "美化",
    "样式",
    "组件",
    "按钮",
    "卡片",
    "导航",
    "弹窗",
    "表单",
    "看板",
    "仪表盘",
    "工作台",
    "后台",
    "控制台",
    "管理系统",
    "作品集",
    "博客",
    "电商",
    "商城",
    "定价页",
    "登录页",
    "引导页",
    "个人主页",
    "待办",
    "笔记",
    "记账",
    "番茄钟",
    "聊天室",
    "应用",
)

_WEB_DESIGN_EN_RE = re.compile(
    r"\b(?:"
    r"ui|ux|web|website|webpage|frontend|landing\s*page|homepage|"
    r"dashboard|pricing\s*page|onboarding|portfolio|blog|store|ecommerce|"
    r"redesign|layout|typography|palette|theme|component|responsive|saas"
    r")\b",
    re.IGNORECASE,
)

_NON_UI_ONLY_SIGNALS: tuple[str, ...] = (
    "仅做调研",
    "只做调研",
    "市场调研",
    "竞品调研",
    "竞品分析",
    "数据分析",
    "指标分析",
    "漏斗分析",
    "seo 审计",
    "seo审计",
    "google ads",
    "谷歌广告",
    "广告投放",
)


def is_web_design_request(
    message: str,
    *,
    project_name: str = "",
    files: list[str] | None = None,
    is_game: bool = False,
) -> bool:
    """判断本轮是否为网页/界面设计或前端构建任务，用于按需注入 UI Design Skill。"""
    if is_game:
        return False

    msg = (message or "").strip()
    msg_lower = msg.lower()
    has_explicit_ui_in_msg = bool(msg) and (
        any(kw in msg_lower for kw in _WEB_DESIGN_ZH_KEYWORDS)
        or bool(_WEB_DESIGN_EN_RE.search(msg))
    )

    # 纯调研 / 纯数据分析 / 纯广告方案且未要求建站或改页面时，不注入 UI 技能省 token
    if msg and any(sig in msg_lower for sig in _NON_UI_ONLY_SIGNALS) and not has_explicit_ui_in_msg:
        return False

    if has_explicit_ui_in_msg:
        return True

    proj = (project_name or "").strip()
    if proj:
        proj_lower = proj.lower()
        if any(kw in proj_lower for kw in _WEB_DESIGN_ZH_KEYWORDS) or _WEB_DESIGN_EN_RE.search(proj):
            return True

    if files:
        lower_files = {p.lower() for p in files}
        if "index.html" in lower_files or any(p.endswith(".css") for p in lower_files):
            return True
    return False


def resolve_effective_mode(
    requested_mode: Mode,
    message: str,
    *,
    bugfix: bool = False,
) -> tuple[Mode, bool, str]:
    """根据请求模式与用户消息内容决定本轮实际运行模式。

    返回 ``(effective_mode, escalated, reason)``：
    - ``escalated=False`` 时 ``reason=""``；
    - ``escalated=True`` 时 ``effective_mode == "team"``，``reason`` 为面向用户的简短中文说明。
    """
    if requested_mode != "engineer" or bugfix:
        return requested_mode, False, ""

    text = (message or "").strip()
    if not text:
        return requested_mode, False, ""

    lower = text.lower()

    # 1. 明确 @团队角色点名
    mention = _TEAM_MENTION_RE.search(text)
    if mention:
        who = mention.group(1).capitalize()
        return "team", True, f"识别到 @{who} 协作点名，已自动切换为团队模式"

    # 2. 命中明确跨职能/架构/调研/增长/数据专家信号
    matched_domains: list[str] = []
    for label, keywords in _SPECIALIST_SIGNALS:
        if any(kw in lower for kw in keywords):
            matched_domains.append(label)
    if matched_domains:
        summary = "与".join(matched_domains[:2])
        return "team", True, f"需求涉及{summary}，已自动切换为团队模式"

    # 3. 平台级 / 多模块复杂系统评估
    complexity_hits = sum(1 for kw in _COMPLEXITY_KEYWORDS if kw in lower)
    list_items = len(_LIST_ITEM_RE.findall(text))

    if complexity_hits >= 2:
        return "team", True, "检测到多模块复杂系统需求，已自动切换为团队模式"

    if list_items >= 3 and (len(text) >= 80 or complexity_hits >= 1):
        return "team", True, "检测到多项拆分需求，已自动切换为团队模式"

    if len(text) >= 160 and complexity_hits >= 1:
        return "team", True, "任务描述较复杂，已自动切换为团队模式"

    return requested_mode, False, ""


# Codex PPT 12 套内置视觉风格自动匹配（显式点名优先，其次按演示场景推理，默认清爽专业风）
DEFAULT_SLIDES_STYLE = "清爽专业风"

_SLIDES_EXPLICIT_STYLE_RULES: tuple[tuple[str, tuple[str, ...]], ...] = (
    ("麦肯锡风格", ("麦肯锡风格", "麦肯锡风", "麦肯锡", "mckinsey", "bcg风格", "咨询风")),
    ("党政红风格", ("党政红风格", "党政红", "党建风", "政务红")),
    ("数据仪表盘风", ("数据仪表盘风", "数据仪表盘", "仪表盘风", "看板风")),
    ("科研答辩风", ("科研答辩风", "科研答辩", "学术答辩风")),
    ("电子墨水杂志风", ("电子墨水杂志风", "电子墨水", "墨水屏风", "e-ink", "eink")),
    ("创意杂志风", ("创意杂志风", "创意杂志", "杂志风", "editorial")),
    ("手绘技术解释风", ("手绘技术解释风", "手绘技术风", "手绘技术", "技术解释风")),
    ("手绘白板风", ("手绘白板风", "手绘白板", "白板风")),
    ("教学课件风", ("教学课件风", "教学课件", "课件风")),
    ("复古扁平插画风", ("复古扁平插画风", "复古扁平", "扁平插画风")),
    ("温暖手工风", ("温暖手工风", "温暖手工", "手工风")),
    ("清爽专业风", ("清爽专业风", "清爽专业")),
)

_SLIDES_SCENARIO_STYLE_RULES: tuple[tuple[str, tuple[str, ...]], ...] = (
    (
        "党政红风格",
        ("党政", "党建", "政务", "政府工作", "国企", "央企", "事业单位", "政策宣讲", "支部", "廉政", "红色教育"),
    ),
    (
        "科研答辩风",
        ("科研", "论文答辩", "基金答辩", "开题报告", "课题", "中期检查", "结题验收", "实验结果", "学术汇报", "实验室汇报"),
    ),
    (
        "数据仪表盘风",
        ("数据分析", "kpi", "业绩汇报", "业绩展示", "运营看板", "商业智能", "指标复盘", "经营数据", "bi看板", "转化漏斗"),
    ),
    (
        "麦肯锡风格",
        ("商业策略", "战略规划", "咨询报告", "商业模式", "组织转型", "增长战略", "行业洞察", "五力模型", "商业计划书", "融资路演", "高管汇报"),
    ),
    (
        "教学课件风",
        ("教学", "课件", "课程", "讲义", "课堂", "专题讲座", "培训课程", "知识点", "教材"),
    ),
    (
        "手绘技术解释风",
        ("原理图解", "架构拆解", "系统原理", "底层原理", "算法讲解", "技术科普", "知识卡片", "源码解析"),
    ),
    (
        "手绘白板风",
        ("头脑风暴", "工作坊", "思路拆解", "共创", "白板推演"),
    ),
    (
        "电子墨水杂志风",
        ("线下演讲", "观点分享", "深度评论", "非虚构", "极简黑白", "思想分享"),
    ),
    (
        "创意杂志风",
        ("品牌发布", "新品发布", "创意提案", "设计作品集", "艺术展", "时尚发布", "品牌展示", "创意工作室"),
    ),
    (
        "复古扁平插画风",
        ("旅游", "旅行", "深度游", "攻略", "城市漫游", "文化活动", "品牌故事", "城市介绍", "非遗"),
    ),
    (
        "温暖手工风",
        ("公益", "支教", "社区活动", "亲子", "成长记录", "生活方式", "手作", "咖啡馆", "烘焙"),
    ),
)


def resolve_slides_style(message: str, *, project_name: str = "") -> str:
    """根据用户消息与项目名匹配最适合的 Codex PPT 内置视觉风格名称。"""
    msg_lower = (message or "").strip().lower()
    proj_lower = (project_name or "").strip().lower()

    # 1. 显式点名风格：优先尊重本轮用户消息（允许中途切换风格），再看项目名
    for text in (msg_lower, proj_lower):
        if not text:
            continue
        for style_name, aliases in _SLIDES_EXPLICIT_STYLE_RULES:
            if any(alias in text for alias in aliases):
                return style_name

    # 2. 按演示主题与受众场景自动推理
    combined = f"{msg_lower}\n{proj_lower}".strip()
    if combined:
        for style_name, keywords in _SLIDES_SCENARIO_STYLE_RULES:
            if any(kw in combined for kw in keywords):
                return style_name

    return DEFAULT_SLIDES_STYLE


# Pixel Asset Master 8 套内置像素调色板自动匹配（显式点名优先，其次按题材画风推理，默认 DB32）
DEFAULT_PIXEL_PALETTE = "DB32"

_PIXEL_EXPLICIT_PALETTE_RULES: tuple[tuple[str, tuple[str, ...]], ...] = (
    ("PICO-8", ("pico-8", "pico8", "pico 8")),
    ("DB32", ("db32", "dawnbringer 32", "dawnbringer32", "dawnbringer")),
    ("Endesga 32", ("endesga 32", "endesga32", "endesga")),
    ("Resurrect 64", ("resurrect 64", "resurrect64", "resurrect")),
    ("Sweetie 16", ("sweetie 16", "sweetie16", "sweetie")),
    ("Ink 5", ("ink 5", "ink5")),
    ("Nuclear Blaze 8", ("nuclear blaze 8", "nuclear blaze")),
    ("Mushi 8", ("mushi 8", "mushi8", "mushi")),
)

_PIXEL_SCENARIO_PALETTE_RULES: tuple[tuple[str, tuple[str, ...]], ...] = (
    (
        "Ink 5",
        ("水墨", "黑白像素", "极简黑白", "单色像素", "monochrome", "ink-wash"),
    ),
    (
        "Sweetie 16",
        ("可爱", "萌系", "q版", "糖果", "治愈", "马卡龙", "pastel", "chibi", "cute"),
    ),
    (
        "Mushi 8",
        ("森林", "田园", "农场", "草木", "牧场", "星露谷", "自然风", "forest", "organic"),
    ),
    (
        "Nuclear Blaze 8",
        ("废土", "工业", "暗黑", "地牢", "末日", "熔岩", "机甲", "industrial", "dark"),
    ),
    (
        "PICO-8",
        ("8-bit", "8bit", "红白机", "fc风", "nes风", "gamejam", "game jam", "极简街机", "复古小游戏"),
    ),
    (
        "Endesga 32",
        ("鲜艳", "高饱和", "童话", "奇幻冒险", "马里奥", "彩色世界", "vibrant", "colorful"),
    ),
    (
        "Resurrect 64",
        ("高精像素", "复杂场景", "精细像素", "rpg大世界", "写实像素", "64色", "rich", "detailed"),
    ),
)


def resolve_pixel_palette(message: str, *, project_name: str = "") -> str:
    """根据用户消息与项目名匹配最适合的 Pixel Asset Master 内置像素调色板名称。"""
    msg_lower = (message or "").strip().lower()
    proj_lower = (project_name or "").strip().lower()

    # 1. 显式点名调色板：优先尊重本轮用户消息（允许中途切换色盘），再看项目名
    for text in (msg_lower, proj_lower):
        if not text:
            continue
        for palette_name, aliases in _PIXEL_EXPLICIT_PALETTE_RULES:
            if any(alias in text for alias in aliases):
                return palette_name

    # 2. 按题材与画风场景自动推理
    combined = f"{msg_lower}\n{proj_lower}".strip()
    if combined:
        for palette_name, keywords in _PIXEL_SCENARIO_PALETTE_RULES:
            if any(kw in combined for kw in keywords):
                return palette_name

    return DEFAULT_PIXEL_PALETTE


