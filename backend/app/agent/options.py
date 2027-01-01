"""ClaudeAgentOptions 构造器与 prompt 组装（设计 §9 公共配置）。

安全与隔离要点（全部有测试锁定）：
- dontAsk + 显式 allowed_tools（Engineer 不含 Agent —— 子代理调用即拒）
- disallowed_tools 直接移出工具面（Bash/WebFetch/WebSearch）
- 宿主隔离 env：CLAUDE_CONFIG_DIR 搬走、禁 auto memory、禁非必要流量、
  去内置 agents、强制子代理前台顺序、禁嵌套
- BYOK 每请求覆盖凭证（并发安全：走 options.env 而非进程 env）
- PreToolUse 牢笼（fail-closed）+ PostToolUse 文件追踪挂钩
- kwargs 按 OPTIONS_CLS 字段过滤（SDK 版本漂移防御）
"""

from __future__ import annotations

import dataclasses
from pathlib import Path
from typing import Any, Awaitable, Callable, Literal

from claude_agent_sdk import ClaudeAgentOptions

from ..config import get_settings
from .cage import build_file_tracker, build_path_cage
from .personas import (
    ALEX_PROMPT,
    BUGFIX_PROMPT_SUFFIX,
    EXECUTION_RHYTHM_SUFFIX,
    MIKE_PROMPT,
    SLIDES_PROMPT,
    TEAM_AGENTS,
    get_system_prompt,
    get_team_agents,
)

# 测试可替换（kwargs 防御过滤的锚点）
OPTIONS_CLS = ClaudeAgentOptions

Mode = Literal["engineer", "team", "slides"]

# 直接移出工具面：模型看不到，也就不会白试被拒（省 turn/token）
DISALLOWED_TOOLS = ["Bash", "WebFetch", "WebSearch"]

_BASE_TOOLS = ["Read", "Write", "Edit", "Glob", "Grep"]
_SUBAGENT_TOOL = "Agent"

_MAX_BUFFER_BYTES = 8 * 1024 * 1024  # SDK 默认 1MiB，大工具结果会炸


def build_options(
    mode: Mode,
    model: str | None,
    byok: dict | None,
    workspace: Path,
    *,
    project_id: str | None = None,
    on_deny: Callable[[str, str], None] | None = None,
    publish: Callable[[list[str]], Awaitable[None]] | None = None,
    game_skills: bool = False,
    pixel_skills: bool | None = None,
    pixel_palette: str | None = None,
    web_design_skills: bool = False,
    slides_skills: bool = False,
    slides_style: str | None = None,
) -> Any:
    settings = get_settings()
    if byok:
        # BYOK 必须完整：绝不按字段混用——空的 token 回落服务端凭证会把
        # 服务端网关密钥发给用户指定的 base_url（评审 C1）。
        byok_token = str(byok.get("token") or "").strip()
        byok_base = str(byok.get("base_url") or "").strip()
        if not byok_token or not byok_base:
            raise ValueError("BYOK 配置不完整：base_url 与 token 必须同时提供")
        cred_token, cred_base = byok_token, byok_base
    else:
        cred_token, cred_base = settings.anthropic_auth_token, settings.anthropic_base_url

    env: dict[str, str] = {
        "CLAUDE_CONFIG_DIR": str(settings.claude_config_dir),
        "CLAUDE_CODE_DISABLE_AUTO_MEMORY": "1",
        "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC": "1",
        "CLAUDE_AGENT_SDK_DISABLE_BUILTIN_AGENTS": "1",
        "CLAUDE_CODE_DISABLE_BACKGROUND_TASKS": "1",
        "CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH": "1",
        # 控制单步推理深度，促使模型边做边说而非在首个工具调用前过度思考
        "CLAUDE_CODE_EFFORT_LEVEL": settings.effort,
        # 只进子进程 env，绝不落库/进事件流
        "ANTHROPIC_AUTH_TOKEN": cred_token,
        "ANTHROPIC_BASE_URL": cred_base,
    }
    thinking_config: dict[str, Any] | None = None
    effective_thinking_tokens: int | None = None
    if settings.thinking_mode == "disabled":
        env["MAX_THINKING_TOKENS"] = "0"
        thinking_config = {"type": "disabled"}
    elif settings.thinking_mode == "adaptive":
        thinking_config = {"type": "adaptive"}
    elif settings.max_thinking_tokens > 0:
        env["MAX_THINKING_TOKENS"] = str(settings.max_thinking_tokens)
        effective_thinking_tokens = settings.max_thinking_tokens
        thinking_config = {"type": "enabled", "budget_tokens": settings.max_thinking_tokens}

    allowed_tools = list(_BASE_TOOLS)
    agents: dict | None = None
    system_prompt: str = get_system_prompt(
        mode,
        game_skills=game_skills,
        pixel_skills=pixel_skills,
        pixel_palette=pixel_palette,
        web_design_skills=web_design_skills,
        slides_skills=slides_skills,
        slides_style=slides_style,
    )
    if mode == "team":
        allowed_tools.append(_SUBAGENT_TOOL)
        agents = get_team_agents(
            game_skills=game_skills,
            pixel_skills=pixel_skills,
            pixel_palette=pixel_palette,
            web_design_skills=web_design_skills,
        )

    resolved_model = model or (byok or {}).get("model")

    async def _noop_publish(paths: list[str]) -> None:
        return None

    hooks: dict[str, list] = {
        "PreToolUse": [build_path_cage(workspace, on_deny or (lambda tool, path: None))],
        "PostToolUse": [build_file_tracker(publish or _noop_publish)],
    }

    mcp_servers: dict[str, Any] | None = None
    if project_id and mode != "slides" and settings.sandbox_agent_tool:
        from ..sandbox.agent_tool import (
            SANDBOX_AGENT_TOOL_NAMES,
            SANDBOX_MCP_SERVER_NAME,
            build_sandbox_mcp_server,
        )

        sbx_server = build_sandbox_mcp_server(project_id, workspace)
        if sbx_server is not None:
            mcp_servers = {SANDBOX_MCP_SERVER_NAME: sbx_server}
            for tool_name in SANDBOX_AGENT_TOOL_NAMES:
                if tool_name not in allowed_tools:
                    allowed_tools.append(tool_name)
            if agents and "alex" in agents and hasattr(agents["alex"], "tools"):
                alex_def = agents["alex"]
                extra_tools = [t for t in SANDBOX_AGENT_TOOL_NAMES if t not in alex_def.tools]
                if extra_tools:
                    agents["alex"] = dataclasses.replace(
                        alex_def,
                        tools=[*alex_def.tools, *extra_tools],
                    )

    requested: dict[str, Any] = {
        "cwd": str(workspace),
        "permission_mode": "dontAsk",
        "allowed_tools": allowed_tools,
        "disallowed_tools": list(DISALLOWED_TOOLS),
        "model": resolved_model,
        "system_prompt": system_prompt,
        "setting_sources": [],
        "max_turns": settings.max_turns,
        "effort": settings.effort,
        "thinking": thinking_config,
        "max_thinking_tokens": effective_thinking_tokens,
        "include_partial_messages": True,
        "forward_subagent_text": True,
        "include_hook_events": True,
        "max_buffer_size": _MAX_BUFFER_BYTES,
        "agents": agents,
        "mcp_servers": mcp_servers,
        "hooks": hooks,
        "env": env,
    }
    field_names = {f.name for f in dataclasses.fields(OPTIONS_CLS)}
    kwargs = {k: v for k, v in requested.items() if k in field_names and v is not None}
    return OPTIONS_CLS(**kwargs)


def _format_errors(error_context: dict | None) -> str:
    if not isinstance(error_context, dict):
        return "（无错误详情）"
    errors = error_context.get("errors")
    lines: list[str] = []
    if isinstance(errors, list):
        for err in errors:
            if isinstance(err, dict):
                location = err.get("file") or "?"
                line = err.get("line")
                message = err.get("message") or err.get("error") or ""
                kind = err.get("kind")
                prefix = f"[{kind}] " if kind else ""
                where = f"{location}:{line}" if line else str(location)
                lines.append(f"- {prefix}{where} — {message}")
            else:
                lines.append(f"- {err}")
    if not lines:
        return f"（原始错误上下文）{error_context}"
    return "\n".join(lines)


def build_prompt(
    project_name: str,
    files: list[str],
    history: list[dict],
    message: str,
    bugfix: bool,
    error_context: dict | None,
) -> str:
    """每轮新 session：状态即文件——文件树 + 最近对话 + 用户消息组装上下文。"""
    parts: list[str] = [f"# 项目：{project_name}"]

    if files:
        parts.append("# 当前工作区文件树\n" + "\n".join(f"- {f}" for f in files))
    else:
        parts.append("# 当前工作区为空（从零开始）")

    if history:
        turns = []
        for turn in history:
            role = str(turn.get("role") or "user")
            content = str(turn.get("content") or "")[:2000]
            turns.append(f"[{role}] {content}")
        parts.append("# 最近对话\n" + "\n".join(turns))

    parts.append(f"# 用户消息\n{message}")

    if bugfix:
        parts.append("# 运行时错误报告\n" + _format_errors(error_context))
        parts.append(BUGFIX_PROMPT_SUFFIX)

    parts.append(EXECUTION_RHYTHM_SUFFIX)

    return "\n\n".join(parts)
