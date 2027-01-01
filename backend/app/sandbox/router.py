"""沙箱管理 API 与沙箱预览反向代理路由。

端点：
- GET    /api/projects/{pid}/sandbox            查询状态与可用驱动
- POST   /api/projects/{pid}/sandbox/start      按需启动
- POST   /api/projects/{pid}/sandbox/restart    平滑重启（保留工作区文件）
- POST   /api/projects/{pid}/sandbox/stop       立即停机（保留工作区文件）
- POST   /api/projects/{pid}/sandbox/exec       在沙箱内执行命令（未启动时自动按需唤醒）
- GET    /api/projects/{pid}/sandbox/logs       获取日志缓冲
- DELETE /api/projects/{pid}/sandbox/logs       清空日志缓冲
- GET    /api/projects/{pid}/sandbox/logs/stream SSE 实时日志与状态流
- ANY    /sandbox-preview/{pid}/{path:path}     安全反代至本项目已登记的沙箱端口
"""

from __future__ import annotations

import asyncio
import http.client
import json
from concurrent.futures import ThreadPoolExecutor
from typing import AsyncIterator

from fastapi import APIRouter, HTTPException, Request, Response
from fastapi.responses import RedirectResponse, StreamingResponse

try:
    import httpx
except ImportError:  # pragma: no cover — 极简无 httpx 环境降级独立有界线程池
    httpx = None  # type: ignore[assignment]

from ..config import get_settings
from ..db import get_conn
from ..preview import CSP_SANDBOX, _inject_probe, _project_mode, _project_preview_storage
from ..schemas import SandboxExecRequest, SandboxStartRequest
from .manager import get_sandbox_manager
from .verifier import verify_workspace

api_router = APIRouter(prefix="/api/projects", tags=["sandbox"])
preview_router = APIRouter(prefix="/sandbox-preview", tags=["sandbox-preview"])

_HOP_BY_HOP = frozenset(
    {
        "connection",
        "keep-alive",
        "proxy-authenticate",
        "proxy-authorization",
        "te",
        "trailers",
        "transfer-encoding",
        "upgrade",
        "content-length",
        "content-encoding",
        "host",
    }
)


def _require_project(pid: str) -> str:
    conn = get_conn()
    try:
        row = conn.execute("SELECT mode FROM projects WHERE id = ?", (pid,)).fetchone()
    finally:
        conn.close()
    if row is None:
        raise HTTPException(404, "项目不存在")
    return str(row["mode"])


@api_router.get("/{pid}/sandbox")
async def get_sandbox_status(pid: str) -> dict:
    _require_project(pid)
    ws = get_settings().workspace_of(pid)
    return await get_sandbox_manager().status_dict(pid, ws)


@api_router.post("/{pid}/sandbox/start")
async def start_sandbox(pid: str, body: SandboxStartRequest | None = None) -> dict:
    _require_project(pid)
    ws = get_settings().workspace_of(pid)
    req = body or SandboxStartRequest()
    try:
        return await get_sandbox_manager().start(
            pid,
            ws,
            command_override=req.command,
            force_restart=req.force_restart,
        )
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    except RuntimeError as exc:
        raise HTTPException(503, str(exc)) from exc


@api_router.post("/{pid}/sandbox/restart")
async def restart_sandbox(pid: str, body: SandboxStartRequest | None = None) -> dict:
    _require_project(pid)
    ws = get_settings().workspace_of(pid)
    req = body or SandboxStartRequest()
    try:
        return await get_sandbox_manager().start(
            pid,
            ws,
            command_override=req.command,
            force_restart=True,
        )
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    except RuntimeError as exc:
        raise HTTPException(503, str(exc)) from exc


@api_router.post("/{pid}/sandbox/stop")
async def stop_sandbox(pid: str) -> dict:
    _require_project(pid)
    ws = get_settings().workspace_of(pid)
    return await get_sandbox_manager().stop(pid, ws, reason="用户手动停止")


@api_router.post("/{pid}/sandbox/keepalive")
async def keepalive_sandbox(pid: str) -> dict:
    _require_project(pid)
    get_sandbox_manager().touch(pid)
    return {"ok": True}


@api_router.post("/{pid}/sandbox/exec")
async def exec_sandbox_command(pid: str, body: SandboxExecRequest) -> dict:
    _require_project(pid)
    ws = get_settings().workspace_of(pid)
    try:
        return await get_sandbox_manager().exec_command(
            pid,
            ws,
            body.command,
            timeout_sec=body.timeout_sec,
            source=body.source,
        )
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    except RuntimeError as exc:
        raise HTTPException(503, str(exc)) from exc


@api_router.post("/{pid}/sandbox/verify")
async def verify_sandbox_project(pid: str, live: bool = True) -> dict:
    """执行交付前静态审计 +（动态项目）真实启动与 HTTP/API 探活自检。"""
    _require_project(pid)
    ws = get_settings().workspace_of(pid)
    return await verify_workspace(pid, ws, run_live=live)


@api_router.get("/{pid}/sandbox/logs")
async def list_sandbox_logs(pid: str) -> dict:
    _require_project(pid)
    return {"logs": get_sandbox_manager().get_logs(pid)}


@api_router.delete("/{pid}/sandbox/logs")
async def clear_sandbox_logs(pid: str) -> dict:
    _require_project(pid)
    get_sandbox_manager().clear_logs(pid)
    return {"ok": True}


@api_router.get("/{pid}/sandbox/logs/stream")
async def stream_sandbox_logs(pid: str, request: Request) -> StreamingResponse:
    _require_project(pid)
    ws = get_settings().workspace_of(pid)
    mgr = get_sandbox_manager()
    replay, queue = mgr.subscribe(pid)
    initial_status = await mgr.status_dict(pid, ws)

    async def _gen() -> AsyncIterator[str]:
        try:
            yield f"event: status\ndata: {json.dumps(initial_status, ensure_ascii=False)}\n\n"
            for item in replay:
                yield f"event: log\ndata: {json.dumps(item, ensure_ascii=False)}\n\n"
            while True:
                if await request.is_disconnected():
                    break
                try:
                    msg = await asyncio.wait_for(queue.get(), timeout=15.0)
                    ev = msg.get("event", "log")
                    data = json.dumps(msg.get("data", {}), ensure_ascii=False)
                    yield f"event: {ev}\ndata: {data}\n\n"
                except asyncio.TimeoutError:
                    yield ": keepalive\n\n"
        finally:
            mgr.unsubscribe(pid, queue)

    return StreamingResponse(
        _gen(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


# ---- 沙箱预览安全反向代理 ----


_PROXY_CLIENT: object | None = None
_PROXY_EXECUTOR: ThreadPoolExecutor | None = None


def _get_proxy_client():
    global _PROXY_CLIENT
    if httpx is None:
        return None
    if _PROXY_CLIENT is None:
        _PROXY_CLIENT = httpx.AsyncClient(
            follow_redirects=False,
            limits=httpx.Limits(max_connections=100, max_keepalive_connections=20),
            timeout=httpx.Timeout(15.0, connect=5.0),
        )
    return _PROXY_CLIENT


def _get_proxy_executor() -> ThreadPoolExecutor:
    global _PROXY_EXECUTOR
    if _PROXY_EXECUTOR is None:
        _PROXY_EXECUTOR = ThreadPoolExecutor(max_workers=16, thread_name_prefix="sandbox-proxy")
    return _PROXY_EXECUTOR


async def close_proxy_client() -> None:
    """优雅停机时释放异步代理连接池与降级线程池。"""
    global _PROXY_CLIENT, _PROXY_EXECUTOR
    client = _PROXY_CLIENT
    _PROXY_CLIENT = None
    if client is not None and hasattr(client, "aclose"):
        try:
            await client.aclose()  # type: ignore[union-attr]
        except Exception:
            pass
    executor = _PROXY_EXECUTOR
    _PROXY_EXECUTOR = None
    if executor is not None:
        executor.shutdown(wait=False)


def _forward_http(
    host: str,
    port: int,
    method: str,
    target_path: str,
    headers: dict[str, str],
    body: bytes,
) -> tuple[int, list[tuple[str, str]], bytes]:
    conn = http.client.HTTPConnection(host, port, timeout=12.0)
    try:
        conn.request(method, target_path, body=body or None, headers=headers)
        resp = conn.getresponse()
        data = resp.read()
        return resp.status, list(resp.getheaders()), data
    finally:
        conn.close()


def _forward_http_with_head_fallback(
    host: str,
    port: int,
    method: str,
    target_path: str,
    headers: dict[str, str],
    body: bytes,
) -> tuple[int, list[tuple[str, str]], bytes]:
    status, resp_headers, content = _forward_http(host, port, method, target_path, headers, body)
    if method == "HEAD" and status in (405, 501):
        status, resp_headers, content = _forward_http(host, port, "GET", target_path, headers, b"")
    return status, resp_headers, content


async def _forward_async_with_head_fallback(
    host: str,
    port: int,
    method: str,
    target_path: str,
    headers: dict[str, str],
    body: bytes,
) -> tuple[int, list[tuple[str, str]], bytes]:
    """优先走复用连接池的 httpx.AsyncClient 异步转发；无 httpx 时走独立有界线程池避免饿死默认池。"""
    client = _get_proxy_client()
    if client is not None and httpx is not None:
        url = f"http://{host}:{port}{target_path}"
        resp = await client.request(  # type: ignore[union-attr]
            method,
            url,
            headers=headers,
            content=body if body else None,
        )
        if method == "HEAD" and resp.status_code in (405, 501):
            resp = await client.request("GET", url, headers=headers)  # type: ignore[union-attr]
        return resp.status_code, list(resp.headers.items()), resp.content

    loop = asyncio.get_running_loop()
    return await loop.run_in_executor(
        _get_proxy_executor(),
        _forward_http_with_head_fallback,
        host,
        port,
        method,
        target_path,
        headers,
        body,
    )


@preview_router.get("/{pid}")
def sandbox_preview_redirect(pid: str):
    return RedirectResponse(url=f"/sandbox-preview/{pid}/", status_code=301)


@preview_router.api_route(
    "/{pid}/{path:path}",
    methods=["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
)
async def proxy_sandbox_preview(pid: str, path: str, request: Request) -> Response:
    mode = _project_mode(pid)
    if mode is None:
        raise HTTPException(404, "项目不存在")

    mgr = get_sandbox_manager()
    target = mgr.get_proxy_target(pid)
    if target is None:
        raise HTTPException(503, "沙箱未启动，请先启动沙箱后再使用代理预览")

    host, port = target
    mgr.touch(pid)

    upstream_path = "/" + path.lstrip("/")
    if request.url.query:
        upstream_path = f"{upstream_path}?{request.url.query}"

    fwd_headers: dict[str, str] = {"Accept-Encoding": "identity"}
    for k, v in request.headers.items():
        lk = k.lower()
        if lk in _HOP_BY_HOP or lk == "accept-encoding":
            continue
        fwd_headers[k] = v
    fwd_headers["Host"] = f"{host}:{port}"

    body = await request.body() if request.method not in ("GET", "HEAD") else b""
    try:
        status, resp_headers, content = await _forward_async_with_head_fallback(
            host, port, request.method, upstream_path, fwd_headers, body
        )
    except Exception as exc:
        if httpx is not None and isinstance(exc, httpx.HTTPError):
            raise HTTPException(502, f"无法连接到沙箱预览服务：{exc}") from exc
        if isinstance(exc, OSError):
            raise HTTPException(502, f"无法连接到沙箱预览服务：{exc}") from exc
        raise

    out_headers: dict[str, str] = {}
    content_type = "application/octet-stream"
    managed_headers = {
        "access-control-allow-origin",
        "cache-control",
        "content-security-policy",
        "x-content-type-options",
        "x-atoms-preview-mode",
    }
    for k, v in resp_headers:
        lk = k.lower()
        if lk in _HOP_BY_HOP or lk in managed_headers:
            continue
        if lk == "content-type":
            content_type = v
            continue
        out_headers[k] = v

    out_headers["Access-Control-Allow-Origin"] = "*"
    existing_lower = {k.lower() for k in out_headers}
    if "access-control-allow-methods" not in existing_lower:
        out_headers["Access-Control-Allow-Methods"] = "GET, POST, PUT, PATCH, DELETE, OPTIONS"
    if "access-control-allow-headers" not in existing_lower:
        out_headers["Access-Control-Allow-Headers"] = "Content-Type, Authorization, X-Requested-With"
    out_headers["Cache-Control"] = "no-store"
    out_headers["Content-Security-Policy"] = CSP_SANDBOX
    out_headers["X-Content-Type-Options"] = "nosniff"
    out_headers["X-Atoms-Preview-Mode"] = "sandbox"

    if request.method == "OPTIONS" and status in (405, 501):
        return Response(content=b"", status_code=204, headers=out_headers)

    if request.method == "GET" and content_type.lower().startswith("text/html"):
        html = content.decode("utf-8", errors="replace")
        is_root_html = path in ("", "index.html")
        storage_data = _project_preview_storage(pid)
        injected = _inject_probe(
            html,
            slides=(mode == "slides" and is_root_html),
            storage_data=storage_data,
        )
        return Response(
            content=injected,
            status_code=status,
            media_type="text/html; charset=utf-8",
            headers=out_headers,
        )

    return Response(
        content=b"" if request.method == "HEAD" else content,
        status_code=status,
        media_type=content_type,
        headers=out_headers,
    )
