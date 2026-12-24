"""预览管线测试：安全头、探针注入、防穿越、MIME。"""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from app.config import get_settings


@pytest.fixture()
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("ATOMS_DATA_DIR", str(tmp_path / "data"))
    get_settings.cache_clear()
    from app.main import create_app

    with TestClient(create_app()) as c:
        yield c
    get_settings.cache_clear()


@pytest.fixture()
def pid(client):
    r = client.post("/api/projects", json={"name": "预览测试"})
    project_id = r.json()["id"]
    ws = get_settings().workspaces_dir / project_id
    (ws / "src").mkdir(parents=True, exist_ok=True)
    (ws / "index.html").write_text(
        "<!DOCTYPE html>\n<html>\n<head>\n<title>t</title>\n</head>\n<body></body>\n</html>",
        encoding="utf-8",
    )
    (ws / "src" / "app.js").write_text("export const x = 1;", encoding="utf-8")
    (ws / "styles.css").write_text("body{}", encoding="utf-8")
    (ws / "secret.txt").write_text("internal", encoding="utf-8")
    (ws / ".git").mkdir(exist_ok=True)
    (ws / ".git" / "config").write_text("gitcfg", encoding="utf-8")
    return project_id


def test_all_responses_have_acao_and_no_store(client, pid):
    for path in ("index.html", "src/app.js", "styles.css"):
        r = client.get(f"/preview/{pid}/{path}")
        assert r.status_code == 200, r.text
        assert r.headers["access-control-allow-origin"] == "*"
        assert r.headers["cache-control"] == "no-store"


def test_index_html_csp_sandbox_header(client, pid):
    r = client.get(f"/preview/{pid}/index.html")
    assert "sandbox allow-scripts allow-forms allow-pointer-lock" in r.headers.get(
        "content-security-policy", ""
    )


def test_probe_injected_right_after_head(client, pid):
    r = client.get(f"/preview/{pid}/index.html")
    body = r.text
    head_end = body.lower().index("<head>") + len("<head>")
    injected_at = body.index("window.onerror")
    # 钩子紧跟 <head> 之后（title 之前）
    title_at = body.lower().index("<title>")
    assert head_end <= injected_at < title_at
    # 守卫语义：parent 即自身（新窗口独立打开）时不发送
    assert "window.parent === window" in body


def test_probe_injected_for_uppercase_and_attributed_head(client, pid):
    ws = get_settings().workspaces_dir / pid
    (ws / "index.html").write_text(
        "<HTML><HEAD lang='x'><TITLE>T</TITLE></HEAD><BODY></BODY></HTML>", encoding="utf-8"
    )
    body = client.get(f"/preview/{pid}/index.html").text
    head_end = body.upper().index("<HEAD LANG='X'>") + len("<HEAD LANG='X'>")
    assert body.index("window.onerror") >= head_end
    assert body.index("window.onerror") < body.upper().index("<TITLE>")


def test_probe_prepended_when_no_head_tag(client, pid):
    ws = get_settings().workspaces_dir / pid
    (ws / "index.html").write_text("<div>no head</div>", encoding="utf-8")
    body = client.get(f"/preview/{pid}/index.html").text
    assert body.index("window.onerror") < body.index("<div>")


def test_directory_defaults_to_index(client, pid):
    r = client.get(f"/preview/{pid}/")
    assert r.status_code == 200
    assert "window.onerror" in r.text


def test_no_trailing_slash_redirects(client, pid):
    r = client.get(f"/preview/{pid}", follow_redirects=False)
    assert r.status_code in (301, 307, 308)
    assert r.headers["location"].rstrip("/").endswith(pid) or r.headers["location"].endswith(f"{pid}/")
    assert r.headers["location"].endswith("/")


@pytest.mark.parametrize(
    "bad",
    ["../other.db", "/etc/passwd", "a/../../b", ".git/config", "./.git/config"],
)
def test_traversal_and_dotfiles_rejected(client, pid, bad):
    r = client.get(f"/preview/{pid}/{bad}")
    assert r.status_code == 404, f"{bad} 不应可访问"


def test_mime_types(client, pid):
    assert client.get(f"/preview/{pid}/index.html").headers["content-type"].startswith("text/html")
    assert client.get(f"/preview/{pid}/src/app.js").headers["content-type"].startswith(
        "text/javascript"
    )
    assert client.get(f"/preview/{pid}/styles.css").headers["content-type"].startswith("text/css")


def test_missing_project_404(client):
    assert client.get("/preview/nonexistent123/index.html").status_code == 404


def test_missing_file_404(client, pid):
    assert client.get(f"/preview/{pid}/nope.js").status_code == 404


def test_head_request_no_body(client, pid):
    r = client.head(f"/preview/{pid}/index.html")
    assert r.status_code == 200 and r.content == b""
    assert "sandbox" in r.headers.get("content-security-policy", "")


# ---- 幻灯片桥接脚本：只注入幻灯片项目的 index.html ----

@pytest.fixture()
def slides_pid(client):
    r = client.post("/api/projects", json={"name": "演示", "mode": "slides"})
    assert r.json()["mode"] == "slides"
    project_id = r.json()["id"]
    ws = get_settings().workspaces_dir / project_id
    ws.mkdir(parents=True, exist_ok=True)
    (ws / "index.html").write_text(
        "<!DOCTYPE html>\n<html>\n<head>\n<title>t</title>\n</head>\n<body>"
        '<section class="slide" data-title="一"></section>'
        '<section class="slide" data-title="二"></section>'
        "</body>\n</html>",
        encoding="utf-8",
    )
    (ws / "other.html").write_text("<html><head></head><body>o</body></html>", encoding="utf-8")
    return project_id


def test_slides_index_gets_bridge_right_after_probe(client, slides_pid):
    body = client.get(f"/preview/{slides_pid}/").text
    assert body.index("window.onerror") < body.index('"atoms-slides"') < body.index("<title>")


def test_non_slides_index_has_no_bridge(client, pid):
    assert "atoms-slides" not in client.get(f"/preview/{pid}/").text


def test_slides_project_other_html_has_no_bridge(client, slides_pid):
    assert "atoms-slides" not in client.get(f"/preview/{slides_pid}/other.html").text
