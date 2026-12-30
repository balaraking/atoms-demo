"""Agent 沙箱命令执行工具桥接（替代宿主机 Bash，全部经由 SandboxManager 隔离执行）。"""

from __future__ import annotations

from pathlib import Path
from typing import Any

from .manager import get_sandbox_manager

SANDBOX_MCP_SERVER_NAME = "atoms_sandbox"
SANDBOX_EXEC_TOOL_NAME = f"mcp__{SANDBOX_MCP_SERVER_NAME}__sandbox_exec"


async def run_agent_sandbox_command(
    project_id: str,
    workspace: Path,
    command: str,
    *,
    timeout_sec: int = 60,
) -> dict[str, Any]:
    """供 Agent 调用的受控沙箱执行入口：自动按需唤醒沙箱、剥离凭证并记录到终端日志。"""
    mgr = get_sandbox_manager()
    return await mgr.exec_command(
        project_id,
        workspace,
        command,
        timeout_sec=timeout_sec,
        source="agent",
    )


def format_exec_for_agent(result: dict[str, Any]) -> str:
    parts = [f"exit_code: {result['exit_code']} ({result['duration_ms']}ms)"]
    if result.get("timed_out"):
        parts.append("status: TIMED_OUT")
    stdout = (result.get("stdout") or "").strip()
    stderr = (result.get("stderr") or "").strip()
    if stdout:
        parts.append(f"--- stdout ---\n{stdout}")
    if stderr:
        parts.append(f"--- stderr ---\n{stderr}")
    return "\n".join(parts)


def build_sandbox_mcp_server(project_id: str, workspace: Path) -> Any | None:
    """尝试构造 claude-agent-sdk 进程内 MCP 工具服务器；若当前 SDK 不支持则返回 None。"""
    try:
        from claude_agent_sdk import create_sdk_mcp_server, tool
    except ImportError:
        return None

    @tool(
        "sandbox_exec",
        "在当前项目的联网独立执行沙箱内安装依赖（npm/pip）、构建、语法检查或一次性冒烟测试（默认工作目录已是项目根目录，无需 cd 绝对路径；工作区隔离、无宿主机密钥）。严禁在命令中使用 kill/pkill/os.kill 或遍历 /proc 结束进程，也不要后台常驻启动/重启服务（工作台会自动拉起与重启沙箱）。",
        {"command": str, "timeout_sec": int},
    )
    async def _sandbox_exec(args: dict[str, Any]) -> dict[str, Any]:
        cmd = str(args.get("command") or "").strip()
        timeout = int(args.get("timeout_sec") or 60)
        try:
            res = await run_agent_sandbox_command(
                project_id,
                workspace,
                cmd,
                timeout_sec=timeout,
            )
            return {
                "content": [{"type": "text", "text": format_exec_for_agent(res)}],
                "is_error": res["exit_code"] != 0,
            }
        except Exception as exc:
            return {
                "content": [{"type": "text", "text": f"沙箱命令被拒绝或执行失败：{exc}"}],
                "is_error": True,
            }

    return create_sdk_mcp_server(
        name=SANDBOX_MCP_SERVER_NAME,
        version="1.0.0",
        tools=[_sandbox_exec],
    )
