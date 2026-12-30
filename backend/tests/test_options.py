"""options 构造器 + personas 测试。"""

from __future__ import annotations

import dataclasses
from dataclasses import dataclass
from pathlib import Path

import pytest

import app.agent.options as options_mod
from app.agent.options import build_options, build_prompt
from app.agent.personas import (
    ALEX_PROMPT,
    BUGFIX_PROMPT_SUFFIX,
    MIKE_PROMPT,
    SLIDES_PROMPT,
    TEAM_AGENTS,
)
from app.config import get_settings
from app.schemas import ProjectCreate


@pytest.fixture(autouse=True)
def server_env(monkeypatch, tmp_path):
    monkeypatch.setenv("ANTHROPIC_AUTH_TOKEN", "server-token")
    monkeypatch.setenv("ANTHROPIC_BASE_URL", "https://gw.example")
    monkeypatch.setenv("ATOMS_DATA_DIR", str(tmp_path))
    get_settings.cache_clear()
    yield
    get_settings.cache_clear()


@pytest.fixture()
def ws(tmp_path):
    return tmp_path / "ws"


# ---- build_options ----

def test_team_whitelist_contains_agent_and_glob_grep(ws):
    opts = build_options("team", None, None, ws)
    assert set(opts.allowed_tools) >= {"Read", "Write", "Edit", "Glob", "Grep", "Agent"}
    assert opts.agents is not None and set(opts.agents) == {
        "emma",
        "bob",
        "alex",
        "david",
        "sarah",
        "adrian",
        "iris",
    }


def test_engineer_whitelist_excludes_agent(ws):
    opts = build_options("engineer", None, None, ws)
    assert "Agent" not in opts.allowed_tools
    assert opts.agents is None


def test_disallowed_tools_removed_from_surface(ws):
    opts = build_options("engineer", None, None, ws)
    assert opts.disallowed_tools == ["Bash", "WebFetch", "WebSearch"]


def test_permission_mode_dont_ask_and_commons(ws):
    opts = build_options("team", None, None, ws)
    assert opts.permission_mode == "dontAsk"
    assert Path(opts.cwd).resolve() == Path(ws).resolve()
    assert opts.setting_sources == []
    assert opts.include_partial_messages and opts.forward_subagent_text and opts.include_hook_events
    assert (opts.max_buffer_size or 0) > 1 * 1024 * 1024


def test_env_isolation_variables(ws, tmp_path):
    opts = build_options("team", None, None, ws)
    env = opts.env
    assert env["CLAUDE_CONFIG_DIR"] == str(tmp_path / "claude-config")
    assert env["CLAUDE_CODE_DISABLE_AUTO_MEMORY"] == "1"
    assert env["CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC"] == "1"
    assert env["CLAUDE_AGENT_SDK_DISABLE_BUILTIN_AGENTS"] == "1"
    assert env["CLAUDE_CODE_DISABLE_BACKGROUND_TASKS"] == "1"
    assert env["CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH"] == "1"
    assert env["CLAUDE_CODE_EFFORT_LEVEL"] == "low"
    assert env["MAX_THINKING_TOKENS"] == "1024"


def test_server_credentials_from_settings(ws):
    opts = build_options("team", None, None, ws)
    assert opts.env["ANTHROPIC_AUTH_TOKEN"] == "server-token"
    assert opts.env["ANTHROPIC_BASE_URL"] == "https://gw.example"
    assert opts.model is None


def test_byok_overrides_credentials_and_model(ws):
    byok = {"base_url": "https://my.gw", "token": "tok-123", "model": "m2"}
    opts = build_options("team", None, byok, ws)
    assert opts.env["ANTHROPIC_AUTH_TOKEN"] == "tok-123"
    assert opts.env["ANTHROPIC_BASE_URL"] == "https://my.gw"
    assert opts.model == "m2"


def test_model_param_beats_byok_model(ws):
    opts = build_options("team", "m3", {"model": "m2", "token": "t", "base_url": "b"}, ws)
    assert opts.model == "m3"


def test_hooks_cage_and_tracker_attached(ws):
    opts = build_options("team", None, None, ws)
    hooks = opts.hooks or {}
    assert "PreToolUse" in hooks and "PostToolUse" in hooks
    cage = hooks["PreToolUse"][0]
    assert cage.matcher == "Read|Write|Edit|MultiEdit|Glob|Grep"
    assert cage.on_failure == "block"
    tracker = hooks["PostToolUse"][0]
    assert tracker.matcher == "Write|Edit|MultiEdit"


def test_system_prompt_by_mode(ws):
    assert build_options("team", None, None, ws).system_prompt == MIKE_PROMPT
    assert build_options("engineer", None, None, ws).system_prompt == ALEX_PROMPT


def test_slides_mode_uses_slides_prompt_without_subagents(ws):
    opts = build_options("slides", None, None, ws)
    assert opts.system_prompt == SLIDES_PROMPT
    assert "Agent" not in opts.allowed_tools
    assert opts.agents is None
    assert set(opts.allowed_tools) == {"Read", "Write", "Edit", "Glob", "Grep"}


def test_project_create_accepts_slides_mode():
    assert ProjectCreate(name="演示", mode="slides").mode == "slides"


def test_slides_prompt_pins_output_contract():
    for keyword in (
        "index.html",
        '<section class="slide" data-title="页标题">',
        "1280×720",
        "不写翻页逻辑",
        "不使用位图插画",
        "最小必要改动",
    ):
        assert keyword in SLIDES_PROMPT, f"契约缺 {keyword}"


def test_kwargs_filtered_against_options_class(ws, monkeypatch):
    """防御式构造：SDK 版本字段漂移时过滤不认识的 kwargs 而非崩溃。"""

    @dataclass
    class MiniOptions:
        cwd: str | Path | None = None
        allowed_tools: list[str] = dataclasses.field(default_factory=list)

    monkeypatch.setattr(options_mod, "OPTIONS_CLS", MiniOptions)
    opts = build_options("team", None, None, ws)  # 不抛 TypeError
    assert isinstance(opts, MiniOptions)
    assert "Read" in opts.allowed_tools


# ---- build_prompt ----

def test_build_prompt_contains_context():
    prompt = build_prompt(
        project_name="贪吃蛇游戏",
        files=["index.html", "src/app.js"],
        history=[
            {"role": "user", "content": "做个贪吃蛇"},
            {"role": "assistant", "content": "已完成初版"},
        ],
        message="加上暂停功能",
        bugfix=False,
        error_context=None,
    )
    assert "贪吃蛇游戏" in prompt
    assert "index.html" in prompt and "src/app.js" in prompt
    assert "做个贪吃蛇" in prompt and "已完成初版" in prompt
    assert "加上暂停功能" in prompt


def test_build_prompt_bugfix_mode():
    ctx = {
        "errors": [
            {"message": "xxx is not defined", "file": "src/app.js", "line": 12},
        ],
    }
    prompt = build_prompt(
        project_name="游戏",
        files=["index.html"],
        history=[],
        message="修复它",
        bugfix=True,
        error_context=ctx,
    )
    assert "xxx is not defined" in prompt
    assert "src/app.js" in prompt and "12" in prompt
    assert BUGFIX_PROMPT_SUFFIX.strip() in prompt


def test_build_prompt_empty_history_and_files():
    prompt = build_prompt("空项目", [], [], "开跑", False, None)
    assert "开跑" in prompt


# ---- personas 契约 ----

def test_team_agents_definitions():
    expected = {"emma", "bob", "alex", "david", "sarah", "adrian", "iris"}
    assert set(TEAM_AGENTS) == expected
    assert TEAM_AGENTS["emma"].tools == ["Read", "Glob"]
    assert TEAM_AGENTS["bob"].tools == ["Read", "Glob", "Grep"]
    assert set(TEAM_AGENTS["alex"].tools) == {"Read", "Write", "Edit", "Glob", "Grep"}
    for readonly_agent in ("emma", "bob", "david", "sarah", "adrian", "iris"):
        tools = set(TEAM_AGENTS[readonly_agent].tools)
        assert "Write" not in tools and "Edit" not in tools, f"{readonly_agent} 不得拥有写工具"
    for name, d in TEAM_AGENTS.items():
        assert d.description and d.prompt, f"{name} 缺人设"
        assert "{{SHARED_CONTRACT}}" not in d.prompt, f"{name} 存在未展开的模板占位符"


def test_alex_prompt_pins_output_contract():
    for keyword in ("index.html", "importmap", "localStorage", "README.md", "ES Modules"):
        assert keyword in ALEX_PROMPT, f"契约缺 {keyword}"
    assert "npm" in ALEX_PROMPT  # 禁令须明说


def test_mike_prompt_pins_all_team_members():
    for name in ("emma", "bob", "alex", "david", "sarah", "adrian", "iris"):
        assert name in MIKE_PROMPT, f"Mike 提示词未包含成员 {name}"
    assert "{{SHARED_CONTRACT}}" not in MIKE_PROMPT


def test_bugfix_prompt_is_minimal_change_oriented():
    assert BUGFIX_PROMPT_SUFFIX.strip()
    assert "最小" in BUGFIX_PROMPT_SUFFIX


def _rhythm_section(prompt: str) -> str:
    start = prompt.index("## 工作节奏")
    return prompt[start:]


def test_alex_prompt_pins_incremental_rhythm():
    """glm-5.4 在 effort=high 下曾用 5.5 分钟/32k token 在思考里把整个应用起草完，
    第一次工具调用被输出上限截断而失败。提示词必须约束为"说一句 → 立刻做一步"。"""
    section = _rhythm_section(ALEX_PROMPT)
    assert "不要在思考里起草" in section
    assert "一句话" in section and "紧接着" in section
    assert "一次只写一个文件" in section


def test_team_and_slides_prompts_share_incremental_rhythm():
    assert "不要在思考里起草" in SLIDES_PROMPT and "边做边说" in SLIDES_PROMPT
    # Mike 不写文件，但委派时同样要说一步、做一步
    assert "说一步、做一步" in MIKE_PROMPT


def test_execution_rhythm_suffix_is_last_after_domain_skills():
    from app.agent.personas import EXECUTION_RHYTHM_SUFFIX, get_system_prompt, get_team_agents

    eng_game = get_system_prompt("engineer", game_skills=True)
    assert eng_game.endswith(EXECUTION_RHYTHM_SUFFIX)
    team_alex = get_team_agents(game_skills=True)["alex"].prompt
    assert team_alex.endswith(EXECUTION_RHYTHM_SUFFIX)
    prompt = build_prompt("星禾育苗", [], [], "做个数字合并游戏", False, None)
    assert prompt.endswith(EXECUTION_RHYTHM_SUFFIX)


def test_prompts_prevent_vue_runtime_only_blank_screen():
    for label, prompt in (
        ("alex", ALEX_PROMPT),
        ("mike", MIKE_PROMPT),
        ("bob", TEAM_AGENTS["bob"].prompt),
    ):
        assert "runtime-only" in prompt, f"{label} 提示词缺 runtime-only 警示"
        assert "vue.esm-browser.prod.js" in prompt, f"{label} 提示词缺完整版 Vue 入口"
        assert "h()" in prompt, f"{label} 提示词缺 h() 替代方案"
    for label, prompt in (("alex", ALEX_PROMPT), ("mike", MIKE_PROMPT)):
        assert "#app" in prompt and "重新加载" in prompt, f"{label} 提示词缺白屏加载兜底"


def test_prompts_pin_sandbox_relative_paths_and_react_zero_build():
    for label, prompt in (
        ("alex", ALEX_PROMPT),
        ("mike", MIKE_PROMPT),
        ("bob", TEAM_AGENTS["bob"].prompt),
    ):
        assert "相对路径" in prompt, f"{label} 缺子路径相对路径约束"
        assert "window.alert" in prompt and "history.pushState" in prompt, f"{label} 缺沙箱弹窗/路由禁区"
        assert "React.createElement" in prompt and "htm" in prompt, f"{label} 缺 React 零构建约束"


def test_slides_prompt_pins_pdf_and_pptx_export_fidelity():
    for keyword in (
        "相对路径",
        "静态 HTML",
        "print-color-adjust: exact",
        "PDF",
        "PPTX",
    ):
        assert keyword in SLIDES_PROMPT, f"slides 提示词缺导出保真约束：{keyword}"


def test_specialist_prompts_pin_domain_guardrails():
    assert "Out of Scope" in TEAM_AGENTS["emma"].prompt and "本地存储" in TEAM_AGENTS["emma"].prompt
    assert "计算公式" in TEAM_AGENTS["david"].prompt and "绝不编造" in TEAM_AGENTS["david"].prompt
    assert "Core Web Vitals" in TEAM_AGENTS["sarah"].prompt and "robots.txt" in TEAM_AGENTS["sarah"].prompt
    assert "UTM" in TEAM_AGENTS["adrian"].prompt and "合规" in TEAM_AGENTS["adrian"].prompt
    assert "待联网核实清单" in TEAM_AGENTS["iris"].prompt and "未实时抓取网页" in TEAM_AGENTS["iris"].prompt


def test_game_skills_injected_dynamically_for_engineer_and_team(ws):
    eng = build_options("engineer", None, None, ws, game_skills=True)
    assert eng.system_prompt.startswith(ALEX_PROMPT)
    assert "GameDesignOS" in eng.system_prompt
    assert "ED = MD/min" in eng.system_prompt
    assert "src/sprites.js" in eng.system_prompt
    assert "Web Audio" in eng.system_prompt

    team = build_options("team", None, None, ws, game_skills=True)
    assert team.system_prompt.startswith(MIKE_PROMPT)
    assert "GameDesignOS" in team.system_prompt
    assert team.agents is not None
    assert "GameDesignOS" in team.agents["emma"].prompt
    assert "src/sprites.js" in team.agents["bob"].prompt
    assert "GameDesignOS" in team.agents["alex"].prompt and "src/sprites.js" in team.agents["alex"].prompt
    assert "GameDesignOS" in team.agents["iris"].prompt
    assert "ED = MD/min" in team.agents["david"].prompt
    # 只读专家依然保持只读工具集
    for readonly_agent in ("emma", "bob", "david", "sarah", "adrian", "iris"):
        tools = set(team.agents[readonly_agent].tools)
        assert "Write" not in tools and "Edit" not in tools

    # slides 模式不受游戏技能影响
    slides = build_options("slides", None, None, ws, game_skills=True)
    assert slides.system_prompt == SLIDES_PROMPT


def test_mounted_gamedesignos_skill_files_exist():
    from app.agent.personas import GAME_SKILLS_DIR

    for rel in (
        "game_design_os.md",
        "game_craft.md",
        "mike_game.md",
        "gamedesignos/game-concept-architect/SKILL.md",
        "gamedesignos/game-experience-density-optimizer/SKILL.md",
        "gamedesignos/game-experience-analyzer/SKILL.md",
        "gamedesignos/game-design-proposal-writer/SKILL.md",
    ):
        assert (GAME_SKILLS_DIR / rel).is_file(), f"缺少游戏技能文件：{rel}"


def test_web_design_skills_injected_dynamically_for_engineer_and_team(ws):
    eng = build_options("engineer", None, None, ws, web_design_skills=True)
    assert eng.system_prompt.startswith(ALEX_PROMPT)
    assert "UI Design Skill" in eng.system_prompt
    assert "Design Tokens" in eng.system_prompt
    assert "严禁" in eng.system_prompt and "UX Pilot MCP" in eng.system_prompt

    team = build_options("team", None, None, ws, web_design_skills=True)
    assert team.system_prompt.startswith(MIKE_PROMPT)
    assert "UI Design Skill" in team.system_prompt
    assert team.agents is not None
    assert "设计简报" in team.agents["emma"].prompt
    assert "设计令牌" in team.agents["bob"].prompt
    assert "UI Design Skill" in team.agents["alex"].prompt
    assert team.agents["sarah"].prompt == TEAM_AGENTS["sarah"].prompt
    for readonly_agent in ("emma", "bob", "david", "sarah", "adrian", "iris"):
        tools = set(team.agents[readonly_agent].tools)
        assert "Write" not in tools and "Edit" not in tools

    # slides 模式不受网页设计技能影响
    slides = build_options("slides", None, None, ws, web_design_skills=True)
    assert slides.system_prompt == SLIDES_PROMPT


def test_mounted_web_design_skill_files_exist():
    from app.agent.personas import WEB_DESIGN_SKILLS_DIR

    for rel in (
        "ui_design.md",
        "mike_web_design.md",
        "README.md",
        "uxpilot_ui_design/SKILL.md",
        "uxpilot_ui_design/LICENSE.txt",
        "uxpilot_ui_design/NOTICE.txt",
        "uxpilot_ui_design/references/implementing.md",
    ):
        assert (WEB_DESIGN_SKILLS_DIR / rel).is_file(), f"缺少网页设计技能文件：{rel}"


def test_codex_ppt_skills_injected_dynamically_for_slides_only(ws):
    slides = build_options("slides", None, None, ws, slides_skills=True, slides_style="麦肯锡风格")
    assert slides.system_prompt.startswith(SLIDES_PROMPT)
    assert "Codex PPT Skill" in slides.system_prompt
    assert "当前自动匹配的 Codex PPT 视觉风格：麦肯锡风格" in slides.system_prompt
    assert "McKinsey" in slides.system_prompt
    assert "speech.md" in slides.system_prompt
    assert "严禁" in slides.system_prompt and "scripts/image_gen.py" in slides.system_prompt

    # 未知风格名时安全回退到清爽专业风
    fallback = build_options("slides", None, None, ws, slides_skills=True, slides_style="不存在的风")
    assert "当前自动匹配的 Codex PPT 视觉风格：清爽专业风" in fallback.system_prompt

    # engineer 与 team 模式不受 slides_skills 影响
    assert build_options("engineer", None, None, ws, slides_skills=True).system_prompt == ALEX_PROMPT
    assert build_options("team", None, None, ws, slides_skills=True).system_prompt == MIKE_PROMPT


def test_mounted_codex_ppt_skill_files_exist():
    from app.agent.personas import CODEX_PPT_DIR, SLIDES_SKILLS_DIR, list_codex_ppt_styles

    for rel in (
        "codex_ppt_design.md",
        "README.md",
        "codex_ppt/SKILL.md",
        "codex_ppt/LICENSE",
        "codex_ppt/docs/outline-style-and-sample.md",
        "codex_ppt/docs/project-assembly-and-reporting.md",
        "codex_ppt/docs/style-library.md",
    ):
        assert (SLIDES_SKILLS_DIR / rel).is_file(), f"缺少 Codex PPT 技能文件：{rel}"

    styles = list_codex_ppt_styles()
    assert len(styles) == 12
    for style in ("麦肯锡风格", "清爽专业风", "数据仪表盘风", "科研答辩风", "党政红风格", "创意杂志风"):
        assert style in styles
        assert (CODEX_PPT_DIR / "references" / f"{style}.md").is_file()


def test_pixel_asset_master_injected_with_palette_for_game_runs(ws):
    eng = build_options("engineer", None, None, ws, game_skills=True, pixel_palette="PICO-8")
    assert eng.system_prompt.startswith(ALEX_PROMPT)
    assert "Pixel Asset Master" in eng.system_prompt
    assert "当前自动匹配的 Pixel Asset Master 锁定调色板：PICO-8" in eng.system_prompt
    assert "#FF004D" in eng.system_prompt
    assert "project_manager.py" in eng.system_prompt and "finalize_assets.py" in eng.system_prompt
    assert "manifest.json" in eng.system_prompt

    # 未知调色板名安全回退到 DB32
    fallback = build_options("engineer", None, None, ws, game_skills=True, pixel_palette="UnknownPalette")
    assert "当前自动匹配的 Pixel Asset Master 锁定调色板：DB32" in fallback.system_prompt
    assert "#222034" in fallback.system_prompt

    # Team 模式下 Mike / Bob / Alex 收到像素素材规范与同一锁定调色板
    team = build_options("team", None, None, ws, game_skills=True, pixel_palette="Sweetie 16")
    assert "Pixel Asset Master" in team.system_prompt
    assert team.agents is not None
    assert "Pixel Asset Master" in team.agents["bob"].prompt
    assert "Sweetie 16" in team.agents["bob"].prompt and "#ffcd75" in team.agents["bob"].prompt
    assert "Pixel Asset Master" in team.agents["alex"].prompt
    assert "Sweetie 16" in team.agents["alex"].prompt and "#ffcd75" in team.agents["alex"].prompt
    assert "Write" not in set(team.agents["bob"].tools)

    # 非游戏运行或 slides 模式不受影响
    assert "Pixel Asset Master" not in build_options("engineer", None, None, ws, game_skills=False).system_prompt
    assert build_options("slides", None, None, ws, game_skills=True, pixel_palette="PICO-8").system_prompt == SLIDES_PROMPT


def test_mounted_pixel_asset_master_skill_files_exist():
    from app.agent.personas import GAME_SKILLS_DIR, list_pixel_palettes

    for rel in (
        "pixel_asset_master.md",
        "pixel_asset_master/LICENSE",
        "pixel_asset_master/SKILL.md",
        "pixel_asset_master/references/shared-standards.md",
        "pixel_asset_master/references/strategist.md",
        "pixel_asset_master/references/executor-pixel.md",
        "pixel_asset_master/scripts/README.md",
        "pixel_asset_master/templates/design_spec_reference.md",
        "pixel_asset_master/templates/spec_lock_reference.md",
        "pixel_asset_master/templates/palettes/palettes_index.json",
        "pixel_asset_master/templates/sizes/sizes_index.json",
        "pixel_asset_master/templates/sprites/sprites_index.json",
        "pixel_asset_master/workflows/batch-animate.md",
        "pixel_asset_master/workflows/create-palette.md",
    ):
        assert (GAME_SKILLS_DIR / rel).is_file(), f"缺少 Pixel Asset Master 技能文件：{rel}"

    palettes = list_pixel_palettes()
    names = {p["name"] for p in palettes}
    assert len(palettes) == 8
    assert names == {
        "PICO-8",
        "DB32",
        "Endesga 32",
        "Resurrect 64",
        "Sweetie 16",
        "Ink 5",
        "Nuclear Blaze 8",
        "Mushi 8",
    }






