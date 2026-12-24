"""预置演示项目：导出 / 导入 / 首次启动播种。"""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from app import db, seed, versions
from app.config import get_settings


def _insert_project(pid: str, name: str = "演示") -> None:
    conn = db.get_conn()
    conn.execute(
        "INSERT INTO projects(id, name, mode, model, created_at, updated_at)"
        " VALUES (?, ?, 'engineer', NULL, ?, ?)",
        (pid, name, db.now_iso(), db.now_iso()),
    )
    conn.commit()
    conn.close()


def _write(ws: Path, rel: str, content: str) -> None:
    (ws / rel).parent.mkdir(parents=True, exist_ok=True)
    (ws / rel).write_text(content, encoding="utf-8")


def _insert_message(pid: str, role: str, content: str, events_json: str | None = None) -> None:
    conn = db.get_conn()
    conn.execute(
        "INSERT INTO messages(project_id, role, content, events_json, created_at)"
        " VALUES (?, ?, ?, ?, ?)",
        (pid, role, content, events_json or "[]", db.now_iso()),
    )
    conn.commit()
    conn.close()


@pytest.fixture()
def source_env(tmp_path, monkeypatch):
    """带一个"已录制"项目的数据目录：2 个文件、2 个版本、user+assistant 消息。"""
    monkeypatch.setenv("ATOMS_DATA_DIR", str(tmp_path / "data"))
    get_settings.cache_clear()
    db.init()
    pid = "abc123def456"
    _insert_project(pid, "番茄钟")
    settings = get_settings()
    ws = settings.workspace_of(pid)
    _write(ws, "index.html", "<html>v1</html>")
    versions.snapshot(pid, "generate", "首版")
    _write(ws, "src/app.js", "export const v = 2;")
    versions.snapshot(pid, "bugfix", "修复报错")
    events = json.dumps([
        {"type": "RUN_STARTED", "threadId": pid, "runId": "t1", "timestamp": 1760000000000},
        {"type": "TEXT_MESSAGE_START", "messageId": "m1", "agent": "alex", "timestamp": 1760000000010},
        {"type": "CUSTOM", "name": "files.changed", "value": {"changed": ["index.html"]}, "timestamp": 1760000000020},
        {"type": "RUN_FINISHED", "threadId": pid, "runId": "t1", "result": {"version_seq": 1}, "timestamp": 1760000000030},
    ])
    _insert_message(pid, "user", "做个番茄钟")
    _insert_message(pid, "assistant", "已完成。文件在 " + str(ws / "index.html") + " 下", events)
    yield pid, tmp_path / "seed"
    get_settings.cache_clear()


def _fresh_env(monkeypatch, tmp_path) -> None:
    """模拟一台全新机器的空数据目录。"""
    monkeypatch.setenv("ATOMS_DATA_DIR", str(tmp_path / "fresh"))
    get_settings.cache_clear()
    db.init()


# ---- export ----

def test_export_writes_project_files_and_snapshots(source_env):
    pid, seed_dir = source_env
    dest = seed.export_project(pid, seed_dir=seed_dir)
    assert dest == seed_dir / pid
    data = json.loads((dest / "project.json").read_text(encoding="utf-8"))
    assert data["project"]["name"] == "番茄钟"
    assert [m["role"] for m in data["messages"]] == ["user", "assistant"]
    assert [v["seq"] for v in data["versions"]] == [1, 2]
    assert (dest / "workspace" / "index.html").read_text() == "<html>v1</html>"
    assert (dest / "workspace" / "src" / "app.js").exists()
    assert (dest / "snapshots" / "v1" / "index.html").exists()
    assert (dest / "snapshots" / "v2" / "src" / "app.js").exists()


def test_export_scrubs_local_absolute_paths(source_env):
    """种子会进公开仓库：不得把本机 /Users/<用户名>/… 路径提交上去。"""
    pid, seed_dir = source_env
    dest = seed.export_project(pid, seed_dir=seed_dir)
    raw = (dest / "project.json").read_text(encoding="utf-8")
    assert str(get_settings().data_dir) not in raw
    assert "./index.html" in raw
    assert "已完成。文件在 ./index.html 下" in raw


def test_export_never_includes_dot_or_symlink_files(source_env):
    pid, seed_dir = source_env
    ws = get_settings().workspace_of(pid)
    _write(ws, ".hidden", "x")
    (ws / "link.js").symlink_to(ws / "index.html")
    dest = seed.export_project(pid, seed_dir=seed_dir / "clean")
    names = {p.relative_to(dest / "workspace").as_posix() for p in (dest / "workspace").rglob("*") if p.is_file()}
    assert ".hidden" not in names and "link.js" not in names
    assert {"index.html", "src/app.js"} <= names


def test_export_unknown_project_raises(source_env):
    with pytest.raises(LookupError):
        seed.export_project("nope00000000", seed_dir=source_env[1])


# ---- import ----

def test_import_round_trip_into_fresh_data_dir(source_env, monkeypatch, tmp_path):
    pid, seed_dir = source_env
    seed.export_project(pid, seed_dir=seed_dir)

    _fresh_env(monkeypatch, tmp_path)
    imported = seed.import_all(seed_dir=seed_dir)
    assert imported == [pid]

    settings = get_settings()
    ws = settings.workspace_of(pid)
    assert (ws / "index.html").read_text() == "<html>v1</html>"
    assert (ws / "src" / "app.js").exists()

    conn = db.get_conn()
    project = conn.execute("SELECT * FROM projects WHERE id=?", (pid,)).fetchone()
    msgs = conn.execute("SELECT role, events_json FROM messages WHERE project_id=? ORDER BY id", (pid,)).fetchall()
    vers = conn.execute("SELECT seq, source FROM versions WHERE project_id=? ORDER BY seq", (pid,)).fetchall()
    conn.close()
    assert project["name"] == "番茄钟"
    assert [m["role"] for m in msgs] == ["user", "assistant"]
    assert json.loads(msgs[1]["events_json"])[0]["type"] == "RUN_STARTED"
    assert [(v["seq"], v["source"]) for v in vers] == [(1, "generate"), (2, "bugfix")]

    # 快照也拷回来了：回滚可用
    r = versions.restore(pid, 1)
    assert r["source"] == "restore" and r["seq"] == 3
    assert (ws / "index.html").read_text() == "<html>v1</html>"
    assert not (ws / "src" / "app.js").exists()
    get_settings.cache_clear()


def test_import_is_idempotent(source_env, monkeypatch, tmp_path):
    pid, seed_dir = source_env
    seed.export_project(pid, seed_dir=seed_dir)
    _fresh_env(monkeypatch, tmp_path)
    assert seed.import_all(seed_dir=seed_dir) == [pid]
    assert seed.import_all(seed_dir=seed_dir) == []  # 已存在：跳过，不重复
    conn = db.get_conn()
    n = conn.execute("SELECT COUNT(*) AS c FROM messages WHERE project_id=?", (pid,)).fetchone()["c"]
    conn.close()
    assert n == 2
    get_settings.cache_clear()


def test_import_tolerates_bad_seed_dirs(source_env, monkeypatch, tmp_path):
    pid, seed_dir = source_env
    seed.export_project(pid, seed_dir=seed_dir)
    (seed_dir / "not-a-project").mkdir()
    (seed_dir / "broken").mkdir()
    (seed_dir / "broken" / "project.json").write_text("{not json")
    _fresh_env(monkeypatch, tmp_path)
    assert seed.import_all(seed_dir=seed_dir) == [pid]
    get_settings.cache_clear()


# ---- 首次启动播种 ----

def test_seed_if_empty_imports_then_stays_silent(source_env, monkeypatch, tmp_path):
    pid, seed_dir = source_env
    seed.export_project(pid, seed_dir=seed_dir)
    _fresh_env(monkeypatch, tmp_path)
    assert seed.seed_if_empty(seed_dir=seed_dir) == [pid]
    # 评审建了自己的项目后重启：不再重复导入
    assert seed.seed_if_empty(seed_dir=seed_dir) == []
    get_settings.cache_clear()


def test_seed_if_empty_skips_when_user_already_has_projects(source_env, monkeypatch, tmp_path):
    pid, seed_dir = source_env
    seed.export_project(pid, seed_dir=seed_dir)
    _fresh_env(monkeypatch, tmp_path)
    _insert_project("user00000001", "我自己的项目")
    assert seed.seed_if_empty(seed_dir=seed_dir) == []
    conn = db.get_conn()
    ids = {r["id"] for r in conn.execute("SELECT id FROM projects").fetchall()}
    conn.close()
    assert ids == {"user00000001"}
    get_settings.cache_clear()


def test_seed_if_empty_without_seed_dir_is_noop(tmp_path, monkeypatch):
    _fresh_env(monkeypatch, tmp_path)
    assert seed.seed_if_empty(seed_dir=tmp_path / "missing") == []
    get_settings.cache_clear()


def test_app_startup_seeds_when_db_is_empty(source_env, monkeypatch, tmp_path):
    """全新部署：首次启动后首页即有可点开回放的成品项目。"""
    pid, seed_dir = source_env
    seed.export_project(pid, seed_dir=seed_dir)
    monkeypatch.setenv("ATOMS_DATA_DIR", str(tmp_path / "fresh-app"))
    get_settings.cache_clear()
    monkeypatch.setattr(seed, "DEFAULT_SEED_DIR", seed_dir)

    from fastapi.testclient import TestClient

    from app.main import create_app

    with TestClient(create_app()) as c:
        assert [p["id"] for p in c.get("/api/projects").json()] == [pid]
        detail = c.get(f"/api/projects/{pid}").json()
        assert "index.html" in detail["files"]
        assert [v["seq"] for v in detail["versions"]] == [1, 2]
        assert [m["role"] for m in detail["messages"]] == ["user", "assistant"]
    get_settings.cache_clear()
