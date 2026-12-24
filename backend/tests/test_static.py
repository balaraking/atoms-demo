"""单容器形态：FastAPI 托管前端构建产物（SPA）+ API 同源。"""

from __future__ import annotations


import pytest
from fastapi.testclient import TestClient

from app.config import get_settings


@pytest.fixture()
def static_dist(tmp_path):
    dist = tmp_path / "dist"
    (dist / "assets").mkdir(parents=True)
    (dist / "index.html").write_text(
        '<!doctype html><html><head><title>Atoms Demo</title>'
        '<script type="module" src="/assets/app.js"></script></head>'
        "<body>Atoms SPA</body></html>",
        encoding="utf-8",
    )
    (dist / "assets" / "app.js").write_text("console.log('app')", encoding="utf-8")
    return dist


def test_serves_spa_assets_and_api_same_origin(tmp_path, monkeypatch, static_dist):
    monkeypatch.setenv("ATOMS_STATIC_DIR", str(static_dist))
    get_settings.cache_clear()
    from app.main import create_app

    with TestClient(create_app()) as c:
        index = c.get("/")
        assert index.status_code == 200
        assert index.headers["content-type"].startswith("text/html")
        assert "Atoms SPA" in index.text
        assert index.headers["cache-control"] == "no-cache"  # 入口不缓存，避免引用过期哈希资源

        js = c.get("/assets/app.js")
        assert js.status_code == 200
        assert "javascript" in js.headers["content-type"]

        assert c.get("/api/health").status_code == 200
        # 静态目录里的点文件不外泄
        assert c.get("/.env").status_code == 404
    get_settings.cache_clear()


def test_without_static_dir_root_is_404(tmp_path, monkeypatch):
    monkeypatch.setenv("ATOMS_STATIC_DIR", str(tmp_path / "does-not-exist"))
    monkeypatch.setenv("ATOMS_DATA_DIR", str(tmp_path / "data"))
    get_settings.cache_clear()
    from app.main import create_app

    with TestClient(create_app()) as c:
        assert c.get("/").status_code == 404
        assert c.get("/api/health").status_code == 200
    get_settings.cache_clear()


def test_static_dir_outside_data_dir_never_serves_workspaces(tmp_path, monkeypatch, static_dist):
    """静态根只认 ATOMS_STATIC_DIR；data/（工作区、数据库、CLI 配置）不可经静态路由读到。"""
    monkeypatch.setenv("ATOMS_STATIC_DIR", str(static_dist))
    monkeypatch.setenv("ATOMS_DATA_DIR", str(tmp_path / "data"))
    get_settings.cache_clear()
    from app.main import create_app

    with TestClient(create_app()) as c:
        assert c.get("/data/atoms.db").status_code == 404
        assert c.get("/atoms.db").status_code == 404
    get_settings.cache_clear()
