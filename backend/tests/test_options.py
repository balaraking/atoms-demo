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
    assert env["CLAUDE_CODE_EFFORT_LEVEL"] == "medium"
    assert env["MAX_THINKING_TOKENS"] == "4096"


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
