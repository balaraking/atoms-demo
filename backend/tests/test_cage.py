"""路径牢笼与文件追踪钩子测试（假 hook_input dict 直调钩子）。"""

from __future__ import annotations

import pytest

from app.agent.cage import build_file_tracker, build_path_cage, resolve_in_workspace


@pytest.fixture()
def ws(tmp_path):
    w = tmp_path / "ws"
    (w / "src").mkdir(parents=True)
    (w / "index.html").write_text("<html></html>")
    return w


# ---- resolve_in_workspace ----

def test_resolve_valid_relative(ws):
    p = resolve_in_workspace(ws, "src/app.js")
    assert p == (ws / "src" / "app.js").resolve()


def test_resolve_absolute_inside_workspace_allowed(ws):
    p = resolve_in_workspace(ws, str(ws / "index.html"))
    assert p == (ws / "index.html").resolve()


def test_resolve_none_or_empty_returns_root(ws):
    assert resolve_in_workspace(ws, None) == ws.resolve()
    assert resolve_in_workspace(ws, "") == ws.resolve()


@pytest.mark.parametrize(
    "bad",
    ["../x", "/etc/passwd", "/proc/self/environ", "..\\..\\x", "a/../../b", "src/../../.."],
)
def test_resolve_denies_escape(ws, bad):
    assert resolve_in_workspace(ws, bad) is None


def test_resolve_denies_symlink_escape(tmp_path):
    real = tmp_path / "real"
    real.mkdir()
    w = tmp_path / "ws"
    w.mkdir()
    (w / "link").symlink_to(real, target_is_directory=True)
    assert resolve_in_workspace(w, "link") is None


def test_resolve_allows_symlink_inside_workspace(ws):
    (ws / "in").symlink_to(ws / "src", target_is_directory=True)
    assert resolve_in_workspace(ws, "in/app.js") == (ws / "src" / "app.js").resolve()


# ---- PreToolUse 牢笼 ----

async def _call(matcher, hook_input):
    return await matcher.hooks[0](hook_input, "tu-test", None)


@pytest.fixture()
def cage(ws):
    denied: list[tuple[str, str]] = []

    def on_deny(tool: str, path: str) -> None:
        denied.append((tool, path))

    matcher = build_path_cage(ws, on_deny)
    return matcher, denied


def test_cage_matcher_surface(cage):
    matcher, _ = cage
    assert matcher.matcher == "Read|Write|Edit|MultiEdit|Glob|Grep"
    assert matcher.on_failure == "block"  # 钩子异常时 fail-closed


async def test_cage_allows_in_workspace_write(cage):
    matcher, denied = cage
    out = await _call(matcher, {
        "tool_name": "Write",
        "tool_input": {"file_path": "src/app.js", "content": "x"},
    })
    assert out == {}
    assert denied == []


async def test_cage_allows_absolute_path_inside_workspace(cage, ws):
    matcher, denied = cage
    out = await _call(matcher, {
        "tool_name": "Read",
        "tool_input": {"file_path": str(ws / "index.html")},
    })
    assert out == {} and denied == []


async def test_cage_denies_read_outside_and_calls_on_deny(cage):
    matcher, denied = cage
    out = await _call(matcher, {
        "tool_name": "Read",
        "tool_input": {"file_path": "/proc/self/environ"},
    })
    hso = out["hookSpecificOutput"]
    assert hso["hookEventName"] == "PreToolUse"
    assert hso["permissionDecision"] == "deny"
    assert hso["permissionDecisionReason"]
    assert denied == [("Read", "/proc/self/environ")]


async def test_cage_denies_dotdot_relative(cage):
    matcher, denied = cage
    out = await _call(matcher, {
        "tool_name": "Edit",
        "tool_input": {"file_path": "../../atoms.db"},
    })
    assert out["hookSpecificOutput"]["permissionDecision"] == "deny"
    assert denied == [("Edit", "../../atoms.db")]


async def test_cage_allows_grep_without_path(cage):
    matcher, _ = cage
    out = await _call(matcher, {"tool_name": "Grep", "tool_input": {"pattern": "foo"}})
    assert out == {}


async def test_cage_allows_grep_pattern_regex(cage):
    matcher, _ = cage
    # Grep 的 pattern 是正则，不是路径：不校验
    out = await _call(matcher, {"tool_name": "Grep", "tool_input": {"pattern": "a/../b"}})
    assert out == {}


@pytest.mark.parametrize("pattern", ["../../**", "/etc/**", "..\\**"])
async def test_cage_denies_escaping_glob_pattern(cage, pattern):
    matcher, denied = cage
    out = await _call(matcher, {"tool_name": "Glob", "tool_input": {"pattern": pattern}})
    assert out["hookSpecificOutput"]["permissionDecision"] == "deny"
    assert denied == [("Glob", pattern)]


async def test_cage_allows_relative_glob_pattern(cage):
    matcher, _ = cage
    out = await _call(matcher, {"tool_name": "Glob", "tool_input": {"pattern": "src/**/*.js"}})
    assert out == {}


async def test_cage_tolerates_malformed_input(cage):
    matcher, denied = cage
    assert await _call(matcher, {"tool_name": "Read", "tool_input": {}}) == {}
    assert await _call(matcher, {"tool_name": "Read"}) == {}
    assert denied == []


# ---- PostToolUse 文件追踪 ----

async def test_tracker_publishes_new_files_deduped():
    published: list[list[str]] = []

    async def publish(paths: list[str]) -> None:
        published.append(paths)

    matcher = build_file_tracker(publish)
    assert matcher.matcher == "Write|Edit|MultiEdit"

    await matcher.hooks[0]({"tool_name": "Write", "tool_input": {"file_path": "index.html"}}, "tu-1", None)
    await matcher.hooks[0]({"tool_name": "Edit", "tool_input": {"file_path": "index.html"}}, "tu-2", None)
    await matcher.hooks[0]({"tool_name": "Write", "tool_input": {"path": "src/app.js"}}, "tu-3", None)
    assert published == [["index.html"], ["src/app.js"]]


async def test_tracker_ignores_other_tools_and_empty_paths():
    published: list[list[str]] = []

    async def publish(paths: list[str]) -> None:
        published.append(paths)

    matcher = build_file_tracker(publish)
    await matcher.hooks[0]({"tool_name": "Read", "tool_input": {"file_path": "x"}}, "tu-1", None)
    await matcher.hooks[0]({"tool_name": "Write", "tool_input": {}}, "tu-2", None)
    await matcher.hooks[0]({"tool_name": "Write"}, "tu-3", None)
    assert published == []
