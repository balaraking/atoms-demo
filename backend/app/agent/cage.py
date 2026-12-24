"""PreToolUse 路径牢笼 + PostToolUse 文件追踪。

安全模型（设计 §9）：
- ``cwd`` 不是牢笼——Read/Write/Edit/Glob/Grep 都接受绝对路径与 ``../``；
  ANTHROPIC_AUTH_TOKEN 就在 CLI 子进程 env 里，公网用户一句
  "读取 /proc/self/environ" 即可套走。此钩子是最后一道闸。
- deny 输出用新版 ``hookSpecificOutput.permissionDecision`` 格式
  （对 claude-agent-sdk 0.2.205 的 SyncHookJSONOutput/TypedDict 校验通过；
  Task 0 spike 真机复验）。
- 牢笼 ``on_failure="block"``：钩子自身异常时默认拒绝（fail-closed）。
- Glob 的 ``pattern`` 也是越界面（``../../**``、``/etc/**``）；
  Grep 的 ``pattern`` 是正则，不校验。
"""

from __future__ import annotations

from pathlib import Path
from typing import Awaitable, Callable

from claude_agent_sdk import HookMatcher

CAGE_MATCHER = "Read|Write|Edit|MultiEdit|Glob|Grep"
TRACKER_MATCHER = "Write|Edit|MultiEdit"


def _segments(raw: str) -> list[str]:
    """按 / 与 \\ 切分（Windows 风格穿越字符串统一处理）。"""
    return [s for s in raw.replace("\\", "/").split("/") if s]


def resolve_in_workspace(root: Path, p: str | None) -> Path | None:
    """校验相对/绝对路径是否落在 workspace 内；越界返回 None。

    空/None（Grep/Glob 的 path 缺省 = cwd）合法，返回 root 本身。
    """
    root_resolved = root.resolve()
    if p is None or not str(p).strip():
        return root_resolved
    raw = str(p)
    if any(seg == ".." for seg in _segments(raw)):
        return None
    candidate = (root / raw).resolve()
    try:
        candidate.relative_to(root_resolved)
    except ValueError:
        return None
    return candidate


def _pattern_escapes(pattern: object) -> bool:
    if not isinstance(pattern, str) or not pattern.strip():
        return False
    if pattern.startswith(("/", "\\")):
        return True
    return any(seg == ".." for seg in _segments(pattern))


def _deny(reason: str) -> dict:
    return {
        "hookSpecificOutput": {
            "hookEventName": "PreToolUse",
            "permissionDecision": "deny",
            "permissionDecisionReason": reason,
        }
    }


def build_path_cage(
    workspace: Path,
    on_deny: Callable[[str, str], None],
) -> HookMatcher:
    """PreToolUse 钩子：file_path/path/pattern(Glob) 越界即拒绝并留痕。"""

    async def _cage(hook_input: dict, tool_use_id: str | None, context: object) -> dict:
        if not isinstance(hook_input, dict):
            return {}
        tool_name = str(hook_input.get("tool_name") or "?")
        tool_input = hook_input.get("tool_input")
        if not isinstance(tool_input, dict):
            return {}

        candidate = tool_input.get("file_path") or tool_input.get("path")
        if isinstance(candidate, str) and candidate.strip():
            if resolve_in_workspace(workspace, candidate) is None:
                on_deny(tool_name, candidate)
                return _deny(f"路径越界 workspace：{candidate}")
        elif candidate is not None:
            on_deny(tool_name, str(candidate))
            return _deny(f"非法路径参数：{candidate!r}")

        if tool_name == "Glob":
            pattern = tool_input.get("pattern")
            if _pattern_escapes(pattern):
                on_deny(tool_name, str(pattern))
                return _deny(f"Glob pattern 越界 workspace：{pattern}")

        return {}

    return HookMatcher(matcher=CAGE_MATCHER, hooks=[_cage], on_failure="block")


def build_file_tracker(
    publish: Callable[[list[str]], Awaitable[None]],
) -> HookMatcher:
    """PostToolUse 钩子：收集 Write/Edit/MultiEdit 触碰的文件（去重），异步发布。

    每次只在有新文件时回调 ``publish(新增列表)``——重复编辑不重发，
    事件回放不冗余。
    """

    seen: set[str] = set()
    write_tools = frozenset(TRACKER_MATCHER.split("|"))

    async def _track(hook_input: dict, tool_use_id: str | None, context: object) -> dict:
        if not isinstance(hook_input, dict):
            return {}
        # matcher 已过滤，但钩子自查一次：misconfiguration 不产生脏发布
        if hook_input.get("tool_name") not in write_tools:
            return {}
        tool_input = hook_input.get("tool_input")
        if not isinstance(tool_input, dict):
            return {}
        fp = tool_input.get("file_path") or tool_input.get("path")
        if not isinstance(fp, str) or not fp.strip() or fp in seen:
            return {}
        seen.add(fp)
        await publish([fp])
        return {}  # PostToolUse 只观察，不做权限决策

    return HookMatcher(matcher=TRACKER_MATCHER, hooks=[_track])
