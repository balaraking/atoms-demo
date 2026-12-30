"""数据层 + CRUD + files + versions 测试（TestClient，tmp data dir）。"""

from __future__ import annotations

import io
import json
import zipfile

import pytest
from fastapi.testclient import TestClient

from app import db
from app.config import get_settings
from app.db import new_project_id, tokens_of
from app.history import TOOL_RESULT_MAX_CHARS


@pytest.fixture()
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("ATOMS_DATA_DIR", str(tmp_path / "data"))
    get_settings.cache_clear()
    from app.main import create_app

    with TestClient(create_app()) as c:
        yield c
    get_settings.cache_clear()


def make_project(client: TestClient, name: str = "贪吃蛇") -> dict:
    r = client.post("/api/projects", json={"name": name, "mode": "engineer"})
    assert r.status_code == 200, r.text
    return r.json()


def put_file(client: TestClient, pid: str, path: str, content: str) -> dict:
    r = client.put(f"/api/projects/{pid}/files", json={"path": path, "content": content})
    assert r.status_code == 200, r.text
    return r.json()


# ---- 项目 CRUD ----

def test_create_project_and_list(client):
    p = make_project(client)
    assert p["name"] == "贪吃蛇" and p["mode"] == "engineer"
    assert p["id"] and len(p["id"]) == 12
    # 工作区目录已建
    assert (get_settings().workspaces_dir / p["id"]).is_dir()
    r = client.get("/api/projects")
    assert r.status_code == 200
    ids = [row["id"] for row in r.json()]
    assert p["id"] in ids


def test_create_project_defaults(client):
    r = client.post("/api/projects", json={})
    assert r.status_code == 200
    body = r.json()
    assert body["mode"] == "engineer" and body["name"]


def test_project_detail_shape_and_run_default(client):
    p = make_project(client)
    put_file(client, p["id"], "index.html", "<html>hello</html>")
    r = client.get(f"/api/projects/{p['id']}")
    assert r.status_code == 200
    body = r.json()
    assert body["project"]["id"] == p["id"]
    assert body["messages"] == []
    assert isinstance(body["versions"], list) and len(body["versions"]) == 1  # PUT 产生 edit 快照
    assert "index.html" in body["files"]
    assert body["run"] == {"active": False, "turn_id": None}


def test_project_detail_404(client):
    assert client.get("/api/projects/nope123").status_code == 404


def test_project_favorite_persists_in_db(client):
    p = make_project(client, "收藏测试项目")
    assert p["favorited"] is False

    r_on = client.patch(f"/api/projects/{p['id']}/favorite", json={"favorited": True})
    assert r_on.status_code == 200
    assert r_on.json()["favorited"] is True

    # 列表与详情均从数据库读出已收藏状态
    listed = next(row for row in client.get("/api/projects").json() if row["id"] == p["id"])
    assert listed["favorited"] is True
    detail = client.get(f"/api/projects/{p['id']}").json()
    assert detail["project"]["favorited"] is True

    r_off = client.patch(f"/api/projects/{p['id']}/favorite", json={"favorited": False})
    assert r_off.status_code == 200
    assert r_off.json()["favorited"] is False
    listed_after = next(row for row in client.get("/api/projects").json() if row["id"] == p["id"])
    assert listed_after["favorited"] is False


def test_project_favorite_404(client):
    r = client.patch("/api/projects/nope123/favorite", json={"favorited": True})
    assert r.status_code == 404


def test_init_migrates_legacy_projects_table_without_favorited(tmp_path, monkeypatch):
    monkeypatch.setenv("ATOMS_DATA_DIR", str(tmp_path / "legacy"))
    get_settings.cache_clear()
    get_settings().ensure_dirs()
    conn = db.get_conn()
    conn.execute(
        """
        CREATE TABLE projects(
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          mode TEXT NOT NULL DEFAULT 'engineer',
          model TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        )
        """
    )
    conn.execute(
        "INSERT INTO projects(id, name, mode, model, created_at, updated_at)"
        " VALUES ('legacy000001', '旧项目', 'engineer', NULL, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')"
    )
    conn.commit()
    conn.close()

    db.init()
    conn = db.get_conn()
    row = conn.execute("SELECT favorited FROM projects WHERE id = 'legacy000001'").fetchone()
    conn.close()
    assert row["favorited"] == 0
    get_settings.cache_clear()


# ---- 文件读写与牢笼 ----

def test_read_file_content(client):
    p = make_project(client)
    put_file(client, p["id"], "src/app.js", "export const x = 1;")
    r = client.get(f"/api/projects/{p['id']}/files", params={"path": "src/app.js"})
    assert r.status_code == 200
    assert r.json() == {"path": "src/app.js", "content": "export const x = 1;"}


def test_read_missing_file_404(client):
    p = make_project(client)
    assert client.get(f"/api/projects/{p['id']}/files", params={"path": "nope.js"}).status_code == 404


def test_files_tree_excludes_dotfiles(client):
    p = make_project(client)
    put_file(client, p["id"], "index.html", "x")
    put_file(client, p["id"], "src/app.js", "x")
    put_file(client, p["id"], ".hidden", "x")
    put_file(client, p["id"], "src/.secret", "x")
    r = client.get(f"/api/projects/{p['id']}")
    files = r.json()["files"]
    assert "index.html" in files and "src/app.js" in files
    assert all(not f.split("/")[-1].startswith(".") for f in files)


@pytest.mark.parametrize("bad", ["../../atoms.db", "/etc/passwd", "a/../../b"])
def test_rest_cage_get_rejects_escape(client, bad):
    p = make_project(client)
    r = client.get(f"/api/projects/{p['id']}/files", params={"path": bad})
    assert r.status_code == 404


@pytest.mark.parametrize("bad", ["../../atoms.db", "/etc/passwd"])
def test_rest_cage_put_rejects_escape(client, bad):
    p = make_project(client)
    r = client.put(f"/api/projects/{p['id']}/files", json={"path": bad, "content": "evil"})
    assert r.status_code in (400, 404)


# ---- 版本与回滚 ----

def test_put_files_creates_increasing_edit_snapshots(client):
    p = make_project(client)
    s1 = put_file(client, p["id"], "index.html", "<html>v1</html>")
    s2 = put_file(client, p["id"], "index.html", "<html>v2</html>")
    assert s2["seq"] == s1["seq"] + 1
    r = client.get(f"/api/projects/{p['id']}")
    versions = r.json()["versions"]
    assert [v["source"] for v in versions] == ["edit", "edit"]
    assert versions[0]["seq"] < versions[1]["seq"]


def test_restore_creates_new_version_and_reverts_files(client):
    p = make_project(client)
    put_file(client, p["id"], "index.html", "<html>v1 内容A</html>")
    put_file(client, p["id"], "index.html", "<html>v2 内容B</html>")
    r = client.post(f"/api/projects/{p['id']}/versions/1/restore")
    assert r.status_code == 200
    body = r.json()
    assert body["seq"] == 3 and body["source"] == "restore"
    assert "回滚至 v1" in body["summary"]

    # 工作区内容回到 v1
    r = client.get(f"/api/projects/{p['id']}/files", params={"path": "index.html"})
    assert "内容A" in r.json()["content"]

    # 版本列表：3 行，当前生效 = 最大 seq
    r = client.get(f"/api/projects/{p['id']}")
    versions = r.json()["versions"]
    assert [v["seq"] for v in versions] == [1, 2, 3]
    assert versions[-1]["source"] == "restore"
    assert versions[-1].get("current") is True


def test_restore_missing_version_404(client):
    p = make_project(client)
    assert client.post(f"/api/projects/{p['id']}/versions/99/restore").status_code == 404


def test_restore_removes_files_added_after_snapshot(client):
    p = make_project(client)
    put_file(client, p["id"], "index.html", "v1")
    put_file(client, p["id"], "extra.js", "后来加的")
    client.post(f"/api/projects/{p['id']}/versions/1/restore")
    r = client.get(f"/api/projects/{p['id']}")
    assert "extra.js" not in r.json()["files"]  # 回滚=完整恢复快照


# ---- export ----

def test_export_returns_zip(client):
    p = make_project(client)
    put_file(client, p["id"], "index.html", "<html>zip</html>")
    put_file(client, p["id"], "src/app.js", "export {}")
    r = client.get(f"/api/projects/{p['id']}/export")
    assert r.status_code == 200
    zf = zipfile.ZipFile(io.BytesIO(r.content))
    names = set(zf.namelist())
    assert {"index.html", "src/app.js"} <= names
    assert zf.read("index.html") == b"<html>zip</html>"


# ---- models ----

def test_models_endpoint_lists_configured(client, monkeypatch):
    monkeypatch.setenv("ATOMS_MODELS", "glm-4.7, claude-sonnet-4-5")
    get_settings.cache_clear()
    r = client.get("/api/models")
    assert r.status_code == 200
    assert r.json() == {"models": ["glm-4.7", "claude-sonnet-4-5"]}
    get_settings.cache_clear()


def test_models_endpoint_empty_when_unset(client, monkeypatch):
    monkeypatch.delenv("ATOMS_MODELS", raising=False)
    get_settings.cache_clear()
    r = client.get("/api/models")
    assert r.status_code == 200
    assert r.json() == {"models": []}
    get_settings.cache_clear()


# ---- db 纯函数 ----

def test_tokens_of_weights_by_billing_cost():
    """计费当量：input×1 + output×5 + cache_read×0.1 + cache_creation×1.25。

    真实 agent 一轮里 94% 是 cache-read（单价约 1/10），按原样计数会把
    一个贪吃蛇算成 396 万 tokens、直接烧穿日预算。
    """
    usage = {
        "input_tokens": 10,
        "output_tokens": 5,
        "cache_read_input_tokens": 100,
        "cache_creation_input_tokens": 7,
    }
    assert tokens_of(usage) == 54  # 10 + 25 + 10 + 8.75


def test_tokens_of_accepts_camel_case_and_unknown_cost():
    # 网关模型 cost 未知（USD=0/缺失）时 token 仍是真实计数
    assert tokens_of({"inputTokens": 3, "outputTokens": 4}) == 23
    assert tokens_of({}) == 0
    assert tokens_of(None) == 0
    assert tokens_of({"cost_usd": 0.0, "input_tokens": 9}) == 9


def test_new_project_id_shape():
    a, b = new_project_id(), new_project_id()
    assert len(a) == 12 and a != b and a.isalnum()


def test_data_and_config_dirs_are_absolute(monkeypatch):
    """CLAUDE_CONFIG_DIR 若是相对路径，CLI 子进程会把它建进 cwd（即工作区）里，
    污染预览与版本快照。"""
    monkeypatch.delenv("ATOMS_DATA_DIR", raising=False)
    get_settings.cache_clear()
    s = get_settings()
    assert s.data_dir.is_absolute()
    assert s.claude_config_dir.is_absolute()
    assert s.workspaces_dir.is_absolute()
    get_settings.cache_clear()


def test_project_detail_includes_events_json_for_replay(client):
    """刷新页面后前端要靠 events_json 回放 Chat/Terminal——详情接口必须带它。"""
    p = make_project(client)
    events = '[{"type":"RUN_STARTED"},{"type":"RUN_FINISHED","result":{"version_seq":1}}]'
    conn = db.get_conn()
    conn.execute(
        "INSERT INTO messages(project_id, role, content, events_json, created_at)"
        " VALUES (?, 'assistant', ?, ?, ?)",
        (p["id"], "完成", events, db.now_iso()),
    )
    conn.commit()
    conn.close()
    msgs = client.get(f"/api/projects/{p['id']}").json()["messages"]
    # 裁剪会重新序列化：界面靠 JSON.parse 回放，比对解析后的帧即可
    assert json.loads(msgs[0]["events_json"]) == json.loads(events)


def _insert_assistant_message(pid: str, events: str) -> None:
    conn = db.get_conn()
    conn.execute(
        "INSERT INTO messages(project_id, role, content, events_json, created_at)"
        " VALUES (?, 'assistant', ?, ?, ?)",
        (pid, "完成", events, db.now_iso()),
    )
    conn.commit()
    conn.close()


def test_project_detail_compacts_history_but_database_keeps_full_events(client):
    """刷新页面要重新下发全部历史：工具读写的整份文件不进详情响应，库里仍保留原始事件。"""
    p = make_project(client)
    source = "x" * 50000
    _insert_assistant_message(
        p["id"],
        json.dumps(
            [
                {"type": "TOOL_CALL_START", "toolCallId": "t1", "toolCallName": "Write"},
                {
                    "type": "TOOL_CALL_ARGS",
                    "toolCallId": "t1",
                    "delta": json.dumps({"file_path": "index.html", "content": source}),
                },
                {"type": "TOOL_CALL_RESULT", "toolCallId": "t1", "content": "c" * 90000},
            ]
        ),
    )
    msgs = client.get(f"/api/projects/{p['id']}").json()["messages"]
    frames = json.loads(msgs[0]["events_json"])
    assert json.loads(frames[1]["delta"]) == {"file_path": "index.html"}
    assert frames[2]["content"] == "c" * TOOL_RESULT_MAX_CHARS

    conn = db.get_conn()
    try:
        row = conn.execute("SELECT events_json FROM messages WHERE project_id = ?", (p["id"],)).fetchone()
    finally:
        conn.close()
    assert source in row["events_json"]


def test_project_detail_is_gzipped_when_the_client_accepts_it(client):
    """历史对话的详情响应是整份 JSON，慢网络下压缩与否决定了首屏要等多久。"""
    p = make_project(client)
    _insert_assistant_message(
        p["id"],
        json.dumps([{"type": "TEXT_MESSAGE_CONTENT", "messageId": "m1", "delta": "完成" * 2000}]),
    )
    url = f"/api/projects/{p['id']}"
    gzipped = client.get(url, headers={"Accept-Encoding": "gzip"})
    assert gzipped.headers.get("content-encoding") == "gzip"
    assert json.loads(gzipped.json()["messages"][0]["events_json"])[0]["delta"] == "完成" * 2000

    plain = client.get(url, headers={"Accept-Encoding": "identity"})
    assert "content-encoding" not in plain.headers
