"""自动团队模式升级路由与多智能体交接帧编码测试。"""

from __future__ import annotations

import pytest

from app.agent.agui import AguiEncoder
from app.agent.personas import MIKE_PROMPT, TEAM_AGENTS
from app.agent.routing import (
    is_game_request,
    is_web_design_request,
    resolve_effective_mode,
    resolve_pixel_palette,
    resolve_slides_style,
)


@pytest.mark.parametrize(
    "message",
    [
        "做一个简单的番茄钟",
        "把按钮颜色改成深蓝色",
        "请用 Vue 3 组件和响应式状态创建数字合并小游戏星禾育苗，4x4 棋盘，方向键移动并累计计分。",
        "修复点击重置按钮时分数没有清零的问题",
    ],
)
def test_simple_build_requests_stay_in_engineer_mode(message: str):
    mode, escalated, reason = resolve_effective_mode("engineer", message)
    assert mode == "engineer"
    assert escalated is False
    assert reason == ""


@pytest.mark.parametrize(
    "message",
    [
        "我要实现一个atoms网站，你认为需要按照什么架构实现?",
        "帮我先做一份 PRD，再设计架构并搭建完整平台",
        "帮我做一次完整的市场与竞品调研，看看如何做出差异化",
        "请检查这个网站的 SEO 并给出 Google Ads 投放方案",
        "@emma 帮我规划一个多角色协作的 SaaS 工作台",
        "请设计并实现一个企业级协作平台，需要包含：1. 多角色权限管理 2. 项目看板与版本回滚 3. 实时预览与发布系统 4. 数据统计后台与移动端适配",
        "帮我用 GameDesignOS 做一次魂斗罗第一关的体验密度分析与关卡设计",
    ],
)
def test_complex_or_specialist_requests_escalate_to_team_mode(message: str):
    mode, escalated, reason = resolve_effective_mode("engineer", message)
    assert mode == "team"
    assert escalated is True
    assert reason


def test_is_game_request_detects_prompts_projects_and_files():
    assert is_game_request("设计个魂斗罗第一关游戏") is True
    assert is_game_request("做一个像素风横版闯关射击游戏") is True
    assert is_game_request("Build a retro pixel art platformer with boss fight") is True
    assert is_game_request("用 pixel-asset-master 生成一套 32x32 RPG 像素素材和精灵表") is True
    assert is_game_request("帮我做一套无缝地形瓦片和帧动画图集") is True
    assert is_game_request("Create a PICO-8 tileset and sprite sheet") is True
    # 后续微调未提“游戏”，但项目名或工作区文件属于游戏项目
    assert is_game_request("把跳跃改灵敏一点，加上粒子特效", project_name="魂斗罗第一关") is True
    assert is_game_request("优化画面细节", files=["index.html", "src/sprites.js", "src/app.js"]) is True
    assert is_game_request("调一下无缝拼接", files=["index.html", "src/tiles.js"]) is True
    # 非游戏普通 Web 应用不触发，避免白耗 token
    assert is_game_request("做一个番茄钟和待办清单", project_name="日常待办", files=["index.html", "src/app.js"]) is False
    assert is_game_request("设计一个企业 SaaS 官网首页", project_name="企业官网") is False


def test_resolve_pixel_palette_matches_explicit_scenario_and_default():
    # 显式指定优先于项目名，支持中途切换色盘
    assert resolve_pixel_palette("帮我切换成 PICO-8 色盘重新绘制", project_name="水墨像素剑客") == "PICO-8"
    assert resolve_pixel_palette("用 Sweetie 16 生成一套 32x32 精灵") == "Sweetie 16"
    assert resolve_pixel_palette("使用 Endesga 32 调色板做瓦片集") == "Endesga 32"
    assert resolve_pixel_palette("用 Resurrect 64 做高精细地形") == "Resurrect 64"
    assert resolve_pixel_palette("按 Ink 5 风格画黑白像素") == "Ink 5"
    assert resolve_pixel_palette("用 Nuclear Blaze 8 配色") == "Nuclear Blaze 8"
    assert resolve_pixel_palette("用 Mushi 8 画自然生态瓦片") == "Mushi 8"
    assert resolve_pixel_palette("按 DB32 调色板重画") == "DB32"
    # 按题材画风自动推理
    assert resolve_pixel_palette("做一套水墨风像素武侠角色动画") == "Ink 5"
    assert resolve_pixel_palette("画一个可爱萌系 Q版 像素史莱姆") == "Sweetie 16"
    assert resolve_pixel_palette("生成星露谷风格森林农场瓦片集") == "Mushi 8"
    assert resolve_pixel_palette("做暗黑工业地牢熔岩关卡像素素材") == "Nuclear Blaze 8"
    assert resolve_pixel_palette("做个 8-bit 红白机复古小游戏") == "PICO-8"
    assert resolve_pixel_palette("做一个鲜艳的马里奥风格童话平台跳跃游戏") == "Endesga 32"
    assert resolve_pixel_palette("做一个高精像素复杂场景 RPG大世界") == "Resurrect 64"
    # 通用需求安全回退 DB32
    assert resolve_pixel_palette("做一个经典横版射击像素游戏") == "DB32"


def test_is_web_design_request_detects_web_ui_and_skips_games_or_pure_analysis():
    assert is_web_design_request("设计一个企业 SaaS 官网首页") is True
    assert is_web_design_request("Design a better landing page for this app, then build it.") is True
    assert is_web_design_request("把间距调宽一点", files=["index.html", "styles/main.css"]) is True
    # 游戏任务不混入网页设计技能
    assert is_web_design_request("设计个魂斗罗第一关游戏", is_game=True) is False
    # 纯调研 / 纯数据分析 / 纯广告方案不注入 UI 技能
    assert is_web_design_request("只做一次竞品调研和市场分析") is False
    assert is_web_design_request("分析这份 sales.csv 数据分析与漏斗分析") is False
    assert is_web_design_request("准备 Google Ads 广告投放方案") is False


def test_slides_team_and_bugfix_never_auto_escalate():
    assert resolve_effective_mode("slides", "请设计一份包含架构与竞品分析的演示文稿")[0:2] == ("slides", False)
    assert resolve_effective_mode("team", "做一个番茄钟")[0:2] == ("team", False)
    assert resolve_effective_mode("engineer", "系统架构里的按钮点不动了 @bob", bugfix=True)[0:2] == (
        "engineer",
        False,
    )


def test_resolve_slides_style_matches_explicit_and_scenario_styles():
    # 显式指定优先于项目名，支持中途切换风格
    assert resolve_slides_style("帮我改成麦肯锡风格重新排版", project_name="党政年度总结") == "麦肯锡风格"
    assert resolve_slides_style("用电子墨水杂志风做一份科技演讲") == "电子墨水杂志风"
    assert resolve_slides_style("请用党政红风格做一份党建汇报") == "党政红风格"
    # 按演示场景自动推理
    assert resolve_slides_style("做一份 Q3 经营数据与 KPI 业绩汇报") == "数据仪表盘风"
    assert resolve_slides_style("准备一份硕士论文答辩和实验结果展示") == "科研答辩风"
    assert resolve_slides_style("做一份冬季阿勒泰 7 天深度游攻略演示") == "复古扁平插画风"
    assert resolve_slides_style("设计一份企业数字化转型战略规划与商业模式汇报") == "麦肯锡风格"
    assert resolve_slides_style("准备一份数据库索引底层原理与架构拆解分享") == "手绘技术解释风"
    assert resolve_slides_style("帮我做一份 Python 课程教学课件") == "教学课件风"
    # 模糊需求回退到清爽专业风
    assert resolve_slides_style("帮我做一份个人年度工作复盘") == "清爽专业风"


def test_agui_encoder_preserves_reasoning_agent_and_distinct_handoff_runs():
    enc = AguiEncoder(thread_id="p1", run_id="r1")

    # 1. mode.escalated custom frame
    esc_frames = enc.encode(
        "mode.escalated",
        {"from": "engineer", "to": "team", "reason": "检测到架构规划需求，已自动切换为团队模式"},
    )
    assert len(esc_frames) == 1
    assert esc_frames[0]["type"] == "CUSTOM"
    assert esc_frames[0]["name"] == "mode.escalated"
    assert esc_frames[0]["value"]["to"] == "team"

    # 2. reasoning frames carry agent attribution
    think_frames = enc.encode("agent.thinking.start", {"agent": "alex"})
    assert len(think_frames) == 2
    assert think_frames[0]["type"] == "REASONING_START"
    assert think_frames[0]["agent"] == "alex"
    assert think_frames[1]["type"] == "REASONING_MESSAGE_START"
    assert think_frames[1]["agent"] == "alex"

    # 3. repeated delegations to the same subagent get distinct subagentRunIds & handoff metadata
    s1 = enc.encode(
        "stage",
        {
            "agent": "alex",
            "from_agent": "mike",
            "task": "实现首版前端页面",
            "tool_use_id": "tu-1",
            "status": "start",
        },
    )[0]
    f1 = enc.encode(
        "stage",
        {"agent": "alex", "tool_use_id": "tu-1", "status": "done", "is_error": False},
    )[0]
    s2 = enc.encode(
        "stage",
        {
            "agent": "alex",
            "from_agent": "mike",
            "task": "补充边界修复与自检",
            "tool_use_id": "tu-2",
            "status": "start",
        },
    )[0]
    f2 = enc.encode(
        "stage",
        {"agent": "alex", "tool_use_id": "tu-2", "status": "done", "is_error": False},
    )[0]

    assert s1["type"] == "SUBAGENT_STARTED"
    assert s1["fromAgent"] == "mike"
    assert s1["task"] == "实现首版前端页面"
    assert s1["toolCallId"] == "tu-1"
    assert f1["subagentRunId"] == s1["subagentRunId"]
    assert s2["subagentRunId"] != s1["subagentRunId"]
    assert f2["subagentRunId"] == s2["subagentRunId"]


def test_team_prompts_include_conversational_handoff_guidance():
    assert "@Emma" in MIKE_PROMPT and "@Alex" in MIKE_PROMPT
    assert "团队对话与任务指派风格" in MIKE_PROMPT
    for name in ("emma", "bob", "alex", "david", "sarah", "adrian", "iris"):
        assert "@Mike" in TEAM_AGENTS[name].prompt, f"{name} 提示词缺团队对话回传指引"
