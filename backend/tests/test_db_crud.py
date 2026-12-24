"""数据层 + CRUD + files + versions 测试（TestClient，tmp data dir）。"""

from __future__ import annotations

import io
import zipfile

import pytest
from fastapi.testclient import TestClient

from app.config import get_settings
from app.db import new_project_id, tokens_of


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

def test_tokens_of_sums_known_fields():
    usage = {
        "input_tokens": 10,
        "output_tokens": 5,
        "cache_read_input_tokens": 100,
        "cache_creation_input_tokens": 7,
    }
    assert tokens_of(usage) == 122


def test_tokens_of_accepts_camel_case_and_unknown_cost():
    # 网关模型 cost 未知（USD=0/缺失）时 token 仍是真实计数
    assert tokens_of({"inputTokens": 3, "outputTokens": 4}) == 7
    assert tokens_of({}) == 0
    assert tokens_of(None) == 0
    assert tokens_of({"cost_usd": 0.0, "input_tokens": 9}) == 9


def test_new_project_id_shape():
    a, b = new_project_id(), new_project_id()
    assert len(a) == 12 and a != b and a.isalnum()
