"""Agent 沙箱命令执行工具桥接（替代宿主机 Bash，全部经由 SandboxManager 隔离执行）。"""

from __future__ import annotations

from pathlib import Path
from typing import Any

from .manager import get_sandbox_manager
from .verifier import format_verify_for_agent, verify_workspace

SANDBOX_MCP_SERVER_NAME = "atoms_sandbox"
SANDBOX_EXEC_TOOL_NAME = f"mcp__{SANDBOX_MCP_SERVER_NAME}__sandbox_exec"
SANDBOX_VERIFY_TOOL_NAME = f"mcp__{SANDBOX_MCP_SERVER_NAME}__sandbox_verify"
SANDBOX_AGENT_TOOL_NAMES = (SANDBOX_EXEC_TOOL_NAME, SANDBOX_VERIFY_TOOL_NAME)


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

    @tool(
        "sandbox_verify",
        "交付前必跑的一站式防白屏自检工具：自动执行 Python/JS 语法校验、HTML/ES Module 断链与根绝对路径 /... 扫描、沙箱雷区检查；对动态/全栈项目自动重启沙箱并真实请求 GET /、本地静态资源与 /api/* 探活，并回收容器 stderr 报错。写完代码后、回复用户前务必调用一次。",
        {},
    )
    async def _sandbox_verify(_args: dict[str, Any]) -> dict[str, Any]:
        try:
            report = await verify_workspace(project_id, workspace, run_live=True)
            return {
                "content": [{"type": "text", "text": format_verify_for_agent(report)}],
                "is_error": not report["passed"],
            }
        except Exception as exc:
            return {
                "content": [{"type": "text", "text": f"交付自检执行异常：{exc}"}],
                "is_error": True,
            }

    return create_sdk_mcp_server(
        name=SANDBOX_MCP_SERVER_NAME,
        version="1.0.0",
        tools=[_sandbox_exec, _sandbox_verify],
    )
