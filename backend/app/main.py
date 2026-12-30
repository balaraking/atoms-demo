"""FastAPI 应用装配。"""

from __future__ import annotations

import asyncio
import time
from collections import defaultdict, deque
from contextlib import asynccontextmanager, suppress
from importlib.metadata import PackageNotFoundError, version
from typing import AsyncIterator

from fastapi import FastAPI
from fastapi.responses import JSONResponse
from starlette.datastructures import Headers
from starlette.middleware.gzip import GZipMiddleware
from starlette.staticfiles import StaticFiles
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from .config import get_settings
from .schemas import GatewayProbeRequest


def _app_version() -> str:
    try:
        return version("atoms-demo")
    except PackageNotFoundError:
        return "0.0.0-dev"


@asynccontextmanager
async def _lifespan(app: FastAPI) -> AsyncIterator[None]:
    get_settings().ensure_dirs()
    from . import db

    db.init()
    # 首次启动且库为空：导入预置演示项目（之后绝不打扰）
    from . import seed

    seed.seed_if_empty()
    # 预置作品每次启动都同步（数据库在数据卷里：换机器 / 重建卷后靠这一步带回）
    from . import presets

    presets.sync()
    from .sandbox import get_sandbox_manager

    sandbox_mgr = get_sandbox_manager()
    sandbox_mgr.start_reaper()
    try:
        yield
    finally:
        # 优雅停机：先回收全部独立沙箱，再取消仍在运行中的后台 agent 任务
        with suppress(Exception):
            await sandbox_mgr.shutdown_all()
        from . import runs

        active_tasks = [
            state.task
            for state in list(runs.RUNS.values())
            if state.task is not None and not state.task.done()
        ]
        for task in active_tasks:
            task.cancel()
        if active_tasks:
            with suppress(Exception):
                await asyncio.wait(active_tasks, timeout=5.0)
        runs.RUNS.clear()


def create_app() -> FastAPI:
    app = FastAPI(title="Atoms Demo", lifespan=_lifespan)

    from . import chat, files, preview, presets, projects
    from .sandbox import router as sandbox_router

    app.include_router(projects.router)
    app.include_router(presets.router)
    app.include_router(files.router)
    app.include_router(preview.router)
    app.include_router(sandbox_router.api_router)
    app.include_router(sandbox_router.preview_router)
    app.include_router(chat.router)

    @app.get("/api/health")
    def health() -> dict:
        from . import db, gateway

        # ok 只表示应用自身存活；gateway / budget 另报，供运维与首页横幅使用
        settings = get_settings()
        used = db.daily_tokens(db.today())
        limit = settings.daily_token_budget
        return {
            "ok": True,
            "version": _app_version(),
            "gateway": gateway.cached_status(),
            "env_config": {
                "base_url": settings.anthropic_base_url.strip(),
                "api_key_configured": bool(settings.anthropic_auth_token.strip()),
                "default_model": settings.models[0] if settings.models else "",
            },
            "budget": {"used": used, "limit": limit, "exhausted": used >= limit},
        }

    @app.post("/api/gateway/probe")
    async def probe_gateway(body: GatewayProbeRequest) -> dict:
        """供前端配置弹窗点击“测试连接”复用后端探测与 SSRF 校验逻辑。"""
        from . import gateway

        url = (body.base_url or "").strip()
        if not url:
            return {"configured": False, "reachable": False, "detail": "请先填写 API Base URL"}
        try:
            return await asyncio.wait_for(
                asyncio.to_thread(gateway.status, None, url, block_private=True),
                timeout=4.0,
            )
        except asyncio.TimeoutError:
            return {"configured": True, "reachable": False, "detail": "网关探测超时"}

    app.add_middleware(_RateLimitMiddleware)
    # 项目详情是整份历史 JSON（含思考与消息正文），压缩后慢网络下首屏快一个量级；
    # Starlette 的 GZip 中间件默认跳过 text/event-stream，SSE 仍是逐帧下发
    app.add_middleware(GZipMiddleware, minimum_size=1024)

    # 单容器形态：前端构建产物由 FastAPI 托管（必须挂在所有路由之后——catch-all）。
    # hash 路由，无需 SPA 回退；Starlette StaticFiles 自带点路径与越界防护。
    static_dir = get_settings().static_dir
    if static_dir is not None and static_dir.is_dir():
        app.mount("/", _NoCacheHtml(StaticFiles(directory=str(static_dir), html=True)), name="spa")

    return app


class _RateLimitMiddleware:
    """轻量按客户端 IP 滑动窗口限流（仅作用于 /api/*，跳过健康检查与静态预览）。"""

    WINDOW_SECONDS = 60.0

    def __init__(self, app: ASGIApp) -> None:
        self.app = app
        self._hits: dict[str, deque[float]] = defaultdict(deque)

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        path = scope.get("path", "")
        limit = get_settings().rate_limit_rpm
        if limit <= 0 or not path.startswith("/api/") or path == "/api/health":
            await self.app(scope, receive, send)
            return

        client = scope.get("client")
        ip = client[0] if client else "unknown"
        now = time.monotonic()
        cutoff = now - self.WINDOW_SECONDS
        bucket = self._hits[ip]
        while bucket and bucket[0] < cutoff:
            bucket.popleft()
        if len(bucket) >= limit:
            resp = JSONResponse({"detail": "请求过于频繁，请稍后再试"}, status_code=429)
            await resp(scope, receive, send)
            return
        bucket.append(now)
        if len(self._hits) > 2048:
            # 定期清理长时间无请求的 IP，控制内存占用
            stale = [k for k, v in self._hits.items() if not v or v[-1] < cutoff]
            for k in stale:
                self._hits.pop(k, None)
        await self.app(scope, receive, send)


class _NoCacheHtml:
    """入口 HTML 不缓存（避免引用已过期的哈希资源）；只包住静态子应用，不碰 SSE。"""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        async def send_wrapper(message: Message) -> None:
            if message["type"] == "http.response.start":
                headers = Headers(scope=message)
                if headers.get("content-type", "").startswith("text/html") and "cache-control" not in headers:
                    message["headers"] = [*message.get("headers", []), (b"cache-control", b"no-cache")]
            await send(message)

        await self.app(scope, receive, send_wrapper)


app = create_app()
