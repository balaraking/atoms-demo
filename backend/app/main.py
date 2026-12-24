"""FastAPI 应用装配。"""

from __future__ import annotations

from contextlib import asynccontextmanager
from importlib.metadata import PackageNotFoundError, version
from typing import AsyncIterator

from fastapi import FastAPI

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
    yield


def create_app() -> FastAPI:
    app = FastAPI(title="Atoms Demo", lifespan=_lifespan)

    from . import chat, files, preview, projects

    app.include_router(projects.router)
    app.include_router(files.router)
    app.include_router(preview.router)
    app.include_router(chat.router)

    @app.get("/api/health")
    def health() -> dict:
        return {"ok": True, "version": _app_version()}

    return app


app = create_app()
