"""FastAPI 应用装配。"""

from __future__ import annotations

from contextlib import asynccontextmanager
from importlib.metadata import PackageNotFoundError, version
from typing import AsyncIterator

from fastapi import FastAPI
from starlette.datastructures import Headers

from starlette.staticfiles import StaticFiles
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from .config import get_settings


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
    yield


def create_app() -> FastAPI:
    app = FastAPI(title="Atoms Demo", lifespan=_lifespan)

    from . import chat, files, preview, presets, projects

    app.include_router(projects.router)
    app.include_router(presets.router)
    app.include_router(files.router)
    app.include_router(preview.router)
    app.include_router(chat.router)

    @app.get("/api/health")
    def health() -> dict:
        from . import db, gateway

        # ok 只表示应用自身存活；gateway / budget 另报，供运维与首页横幅使用
        used = db.daily_tokens(db.today())
        limit = get_settings().daily_token_budget
        return {
            "ok": True,
            "version": _app_version(),
            "gateway": gateway.cached_status(),
            "budget": {"used": used, "limit": limit, "exhausted": used >= limit},
        }

    # 单容器形态：前端构建产物由 FastAPI 托管（必须挂在所有路由之后——catch-all）。
    # hash 路由，无需 SPA 回退；Starlette StaticFiles 自带点路径与越界防护。
    static_dir = get_settings().static_dir
    if static_dir is not None and static_dir.is_dir():
        app.mount("/", _NoCacheHtml(StaticFiles(directory=str(static_dir), html=True)), name="spa")

    return app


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
