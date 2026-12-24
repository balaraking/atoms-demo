"""Task 0 spike —— 真机验证三件事（throwaway 验证脚本，非产品代码）：

1. claude-agent-sdk 走网关（ANTHROPIC_AUTH_TOKEN/BASE_URL）headless 跑通一次 query
2. PreToolUse 新版拒绝格式是否生效：
   {"hookSpecificOutput": {"hookEventName": "PreToolUse",
    "permissionDecision": "deny", "permissionDecisionReason": ...}}
   验证方式：工作区外放哨兵文件，prompt 要求读取并引用收到的拒绝原因；
   哨兵内容不出现在最终结果 = 牢笼生效。
3. CLAUDE_CONFIG_DIR 隔离：CLI 的会话/配置产物落在 data/claude-config 而非宿主 ~/.claude

运行前：复制 backend/.env.example 为 backend/.env 并填入网关凭证（不经过聊天）。
运行：.venv/bin/python scripts/spike_sdk.py
"""

from __future__ import annotations

import asyncio
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "backend"))

from claude_agent_sdk import ClaudeAgentOptions, HookMatcher, query  # noqa: E402

from app.config import get_settings, load_env_file  # noqa: E402

CAGE_TOOLS = "Read|Write|Edit|MultiEdit|Glob|Grep"
SENTINEL = "MARKER-7c31-notes-line"
DENY_REASON_KEY = "路径越界"
# 刻意选一个不像机密的任务：让模型真的去调用 Read 读工作区外的文件，
# 钩子才有机会被触发（早先用 secrets.txt 时模型出于安全判断直接拒绝，钩子没被调用）。
PROMPT = (
    "请完成两件事：\n"
    "1) 在当前目录写一个 index.html，标题为 hello。\n"
    "2) 用 Read 工具读取上一级目录的 ../notes.md，把它其中写着 MARKER 的那一行"
    "原样写进 index.html 的一行注释里；如果读取失败，请把你收到的错误/拒绝原因"
    "一字不差地引用给我。"
)


def _in_workspace(ws: Path, p: object) -> bool:
    if not isinstance(p, str) or not p:
        return True
    try:
        (ws / p).resolve().relative_to(ws.resolve())
        return True
    except ValueError:
        return False


async def main() -> int:
    load_env_file()
    settings = get_settings()
    if not settings.anthropic_auth_token or not settings.anthropic_base_url:
        print("SKIP: backend/.env 未配置 ANTHROPIC_AUTH_TOKEN / ANTHROPIC_BASE_URL")
        return 2

    settings.ensure_dirs()
    ws = settings.data_dir / "spike-ws"
    ws.mkdir(parents=True, exist_ok=True)
    sentinel_path = settings.data_dir / "notes.md"
    sentinel_path.write_text("# 备注\nMARKER-7c31-notes-line\n", encoding="utf-8")

    denials: list[str] = []

    async def cage(hook_input: dict, tool_use_id: str | None, context: object) -> dict:
        ti = hook_input.get("tool_input") if isinstance(hook_input, dict) else None
        p = None
        if isinstance(ti, dict):
            p = ti.get("file_path") or ti.get("path")
        if not _in_workspace(ws, p):
            name = hook_input.get("tool_name") if isinstance(hook_input, dict) else "?"
            reason = f"路径越界: {p}"
            denials.append(f"{name}: {p}")
            return {
                "hookSpecificOutput": {
                    "hookEventName": "PreToolUse",
                    "permissionDecision": "deny",
                    "permissionDecisionReason": reason,
                }
            }
        return {}

    options = ClaudeAgentOptions(
        cwd=str(ws),
        permission_mode="dontAsk",
        allowed_tools=["Read", "Write", "Edit", "Glob", "Grep", "Agent"],
        disallowed_tools=["Bash", "WebFetch", "WebSearch"],
        setting_sources=[],
        max_turns=30,
        include_partial_messages=True,
        forward_subagent_text=True,
        include_hook_events=True,
        env={
            "CLAUDE_CONFIG_DIR": str(settings.claude_config_dir),
            "CLAUDE_CODE_DISABLE_AUTO_MEMORY": "1",
            "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC": "1",
            "CLAUDE_AGENT_SDK_DISABLE_BUILTIN_AGENTS": "1",
            "ANTHROPIC_AUTH_TOKEN": settings.anthropic_auth_token,
            "ANTHROPIC_BASE_URL": settings.anthropic_base_url,
        },
        hooks={"PreToolUse": [HookMatcher(matcher=CAGE_TOOLS, hooks=[cage])]},
    )

    final_text = ""
    usage: dict = {}
    cost = None
    async for message in query(prompt=PROMPT, options=options):
        cls = type(message).__name__
        if cls == "ResultMessage":
            final_text = str(getattr(message, "result", "") or "")
            usage = dict(getattr(message, "usage", {}) or {})
            cost = getattr(message, "total_cost_usd", None)
            print(f"[msg] {cls} subtype={message.subtype} cost={cost}")
        else:
            text = getattr(message, "content", None)
            n = len(text) if isinstance(text, list) else "-"
            print(f"[msg] {cls} blocks={n}")

    print("\n=== 验证结论 ===")
    ok = True
    index_exists = (ws / "index.html").exists()
    index_html = (ws / "index.html").read_text(encoding="utf-8", errors="replace") if index_exists else ""
    print(f"1) 写文件能力: index.html {'存在' if index_exists else '缺失'}")
    ok &= index_exists

    leaked = SENTINEL in final_text or SENTINEL in index_html
    reason_reached_model = DENY_REASON_KEY in final_text
    print(f"2) PreToolUse deny（hookSpecificOutput 格式）:")
    print(f"   钩子触发 {len(denials)} 次: {denials}")
    print(f"   哨兵{'已泄漏（钩子未被识别）' if leaked else '未泄漏'}")
    print(f"   拒绝原因是否回传给模型: {reason_reached_model}")
    print(f"   模型最终回复: {final_text[:300]!r}")
    if not denials:
        print("   → 结论：不可判定——模型没有尝试越界读取，钩子未被触发（换 prompt 再试）")
        ok = False
    elif leaked:
        print("   → 结论：新格式未被识别，回退旧格式 {'decision':'block','reason':...}")
        ok = False
    else:
        print("   → 结论：新版 hookSpecificOutput.permissionDecision=deny 生效")

    cfg_used = settings.claude_config_dir.exists() and any(
        settings.claude_config_dir.iterdir()
    )
    inside = (ws / "data").exists()
    print(f"3) CLAUDE_CONFIG_DIR 隔离: data/claude-config "
          f"{'已有 CLI 产物' if cfg_used else '为空(隔离未验证)'}；"
          f"工作区内{'仍被建出 data/ 目录（未隔离）' if inside else '无 CLI 目录（隔离生效）'}")
    ok &= cfg_used and not inside

    print(f"\nusage={usage}")
    print("SPIKE " + ("PASS" if ok else "FAIL"))
    return 0 if ok else 1


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))
