"""预置作品：仓库目录 → 数据库同步，以及克隆为带文件的独立项目。"""

from __future__ import annotations

import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app import db, presets, seed, versions
from app.config import get_settings


def _write(root: Path, rel: str, content: str) -> None:
    (root / rel).parent.mkdir(parents=True, exist_ok=True)
    (root / rel).write_text(content, encoding="utf-8")


def _make_preset(seed_dir: Path, pid: str = "preset-demo", files: dict | None = None, **meta) -> Path:
    """在种子目录里写一个预置：preset.json + files/。"""
    root = seed_dir / "presets" / pid
    manifest = {
        "id": pid,
        "title": meta.get("title", "演示作品"),
        "description": meta.get("description", ""),
        "mode": meta.get("mode", "engineer"),
    }
    (root).mkdir(parents=True, exist_ok=True)
    (root / "preset.json").write_text(json.dumps(manifest, ensure_ascii=False), encoding="utf-8")
    default_files = {"index.html": "<html>hi</html>", "src/app.js": "export const v = 1;"}
    for rel, content in (files if files is not None else default_files).items():
        _write(root, "files/" + rel, content)
    return root


@pytest.fixture()
def fresh_env(tmp_path, monkeypatch):
    """全新数据目录 + 指向临时目录的种子目录。"""
    monkeypatch.setenv("ATOMS_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setattr(seed, "DEFAULT_SEED_DIR", tmp_path / "seed")
    get_settings.cache_clear()
    db.init()
    yield tmp_path / "seed"
    get_settings.cache_clear()


def _rows(sql: str, *args) -> list[dict]:
    conn = db.get_conn()
    try:
        return [dict(r) for r in conn.execute(sql, args).fetchall()]
    finally:
        conn.close()


# ---- sync ----

def test_sync_loads_preset_and_files_into_db(fresh_env):
    _make_preset(fresh_env, title="2048 小游戏")
    assert presets.sync() == ["preset-demo"]

    rows = _rows("SELECT id, title, mode, content_hash FROM presets")
    assert [(r["id"], r["title"], r["mode"]) for r in rows] == [("preset-demo", "2048 小游戏", "engineer")]
    files = _rows("SELECT path, content FROM preset_files WHERE preset_id=? ORDER BY path", "preset-demo")
    assert files == [
        {"path": "index.html", "content": "<html>hi</html>"},
        {"path": "src/app.js", "content": "export const v = 1;"},
    ]


def test_sync_skips_unchanged_and_updates_changed_preset(fresh_env):
    root = _make_preset(fresh_env)
    presets.sync()
    before = _rows("SELECT content_hash, updated_at FROM presets")[0]

    assert presets.sync() == ["preset-demo"]
    assert _rows("SELECT content_hash, updated_at FROM presets")[0] == before  # 未变化：原样不动

    _write(root, "files/index.html", "<html>v2</html>")
    presets.sync()
    after = _rows("SELECT content_hash, updated_at FROM presets")[0]
    assert after["content_hash"] != before["content_hash"]
    assert _rows("SELECT content FROM preset_files WHERE path='index.html'")[0]["content"] == "<html>v2</html>"


def test_sync_drops_files_removed_from_disk(fresh_env):
    root = _make_preset(fresh_env)
    presets.sync()
    (root / "files" / "src" / "app.js").unlink()
    presets.sync()
    assert [r["path"] for r in _rows("SELECT path FROM preset_files")] == ["index.html"]


def test_sync_tolerates_bad_manifest_and_unsafe_files(fresh_env):
    """坏目录不阻塞启动；越界路径、点开头文件、非 UTF-8 文件不入库。"""
    root = _make_preset(fresh_env)
    (fresh_env / "presets" / "broken").mkdir()
    (fresh_env / "presets" / "broken" / "preset.json").write_text("{not json", encoding="utf-8")
    (fresh_env / "presets" / "no-manifest").mkdir()
    _write(root, "files/.hidden", "x")
    _write(root, "files/data/.env", "secret")
    (root / "files" / "logo.bin").write_bytes(b"\xff\xfe\x00bin")
    (root / "files" / "escape").symlink_to(fresh_env / "outside.txt")

    assert presets.sync() == ["preset-demo"]
    paths = sorted(r["path"] for r in _rows("SELECT path FROM preset_files"))
    assert paths == ["index.html", "src/app.js"]


def test_sync_removes_presets_whose_directory_is_gone(fresh_env):
    _make_preset(fresh_env)
    presets.sync()
    import shutil

    shutil.rmtree(fresh_env / "presets" / "preset-demo")
    assert presets.sync() == []
    assert _rows("SELECT * FROM presets") == []
    assert _rows("SELECT * FROM preset_files") == []


def test_sync_without_presets_dir_is_noop(fresh_env):
    assert presets.sync() == []


# ---- clone ----

def test_clone_writes_files_version_and_no_messages(fresh_env):
    _make_preset(fresh_env, title="2048 小游戏", description="d")
    presets.sync()

    project = presets.clone("preset-demo", None, None)
    pid = project["id"]
    assert project["name"] == "2048 小游戏"
    assert project["has_preview"] is True

    ws = get_settings().workspace_of(pid)
    assert sorted(p.relative_to(ws).as_posix() for p in ws.rglob("*") if p.is_file()) == ["index.html", "src/app.js"]
    assert (ws / "index.html").read_text(encoding="utf-8") == "<html>hi</html>"

    vers = versions.list_versions(pid)
    assert [(v["seq"], v["source"], v["summary"]) for v in vers] == [(1, "preset", "来自预置：2048 小游戏")]
    assert _rows("SELECT * FROM messages WHERE project_id=?", pid) == []


def test_clone_accepts_custom_name_and_model(fresh_env):
    _make_preset(fresh_env)
    presets.sync()
    project = presets.clone("preset-demo", "我的副本", "claude-sonnet-4-6")
    assert (project["name"], project["model"], project["mode"]) == ("我的副本", "claude-sonnet-4-6", "engineer")


def test_clones_are_independent_copies(fresh_env):
    """改克隆出来的项目，不影响预置，也不影响另一个克隆。"""
    _make_preset(fresh_env)
    presets.sync()
    a = presets.clone("preset-demo", None, None)["id"]
    b = presets.clone("preset-demo", None, None)
    assert a != b["id"]

    ws_a = get_settings().workspace_of(a)
    (ws_a / "index.html").write_text("<html>changed</html>", encoding="utf-8")
    (ws_a / "extra.txt").write_text("x", encoding="utf-8")

    assert (get_settings().workspace_of(b["id"]) / "index.html").read_text(encoding="utf-8") == "<html>hi</html>"
    c = presets.clone("preset-demo", None, None)
    ws_c = get_settings().workspace_of(c["id"])
    assert not (ws_c / "extra.txt").exists()
    assert (ws_c / "index.html").read_text(encoding="utf-8") == "<html>hi</html>"


def test_clone_unknown_or_empty_preset_raises(fresh_env):
    _make_preset(fresh_env, "preset-empty", files={})
    presets.sync()
    with pytest.raises(LookupError):
        presets.clone("nope", None, None)
    with pytest.raises(ValueError):
        presets.clone("preset-empty", None, None)
    assert _rows("SELECT * FROM projects") == []  # 失败时不留下空项目


# ---- HTTP ----

def test_presets_endpoints_after_startup(fresh_env, monkeypatch):
    _make_preset(fresh_env)
    from app.main import create_app

    with TestClient(create_app()) as c:  # 启动即同步：克隆不需要任何额外步骤
        listed = c.get("/api/presets").json()
        assert listed == [
            {
                "id": "preset-demo",
                "title": "演示作品",
                "description": "",
                "mode": "engineer",
                "file_count": 2,
            }
        ]

        res = c.post("/api/presets/preset-demo/clone", json={"name": "我的副本"})
        assert res.status_code == 200
        pid = res.json()["id"]

        detail = c.get(f"/api/projects/{pid}").json()
        assert detail["files"] == ["index.html", "src/app.js"]
        assert detail["messages"] == []
        assert [(v["seq"], v["source"]) for v in detail["versions"]] == [(1, "preset")]
        assert c.get(f"/preview/{pid}/").status_code == 200

        assert c.post("/api/presets/missing/clone", json={}).status_code == 404


def test_shipped_presets_are_valid():
    """随仓库发布的两个预置：清单完整、有 index.html、全部是 UTF-8 文本。"""
    root = presets._default_seed_dir()
    ids = sorted(p["id"] for p in presets.load_all(root))
    assert ids == ["preset-2048-game", "preset-flink-atlas"]
    for preset in presets.load_all(root):
        assert preset["title"].strip()
        assert preset["description"].strip()
        assert "index.html" in preset["files"]
        assert len(preset["files"]) >= 5
