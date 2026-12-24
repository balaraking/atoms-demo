"""模型网关可达性探测（发起对话前预检 + /api/health 展示）。"""

from __future__ import annotations

import socket
import urllib.parse

import pytest
from fastapi.testclient import TestClient

from app import db, gateway
from app.config import get_settings


class _FakeConnector:
    def __init__(self, outcome=None, delay=0.0):
        self.outcome = outcome
        self.delay = delay
        self.calls: list[tuple[str, int]] = []

    def __call__(self, address, timeout):
        self.calls.append(address)
        if self.delay:
            time_sleep(self.delay)
        if isinstance(self.outcome, Exception):
            raise self.outcome
        return _FakeSocket()


class _FakeSocket:
    def close(self):
        pass


def time_sleep(_seconds):
    return None


@pytest.fixture()
def env(tmp_path, monkeypatch):
    monkeypatch.setenv("ATOMS_DATA_DIR", str(tmp_path / "data"))
    get_settings.cache_clear()
    yield
    get_settings.cache_clear()


def _set_gateway(monkeypatch, url: str) -> None:
    monkeypatch.setenv("ANTHROPIC_BASE_URL", url)
    monkeypatch.setenv("ANTHROPIC_AUTH_TOKEN", "tok")
    get_settings.cache_clear()


def test_unconfigured_gateway_is_reported(env, monkeypatch):
    monkeypatch.delenv("ANTHROPIC_BASE_URL", raising=False)
    get_settings.cache_clear()
    status = gateway.status()
    assert status["configured"] is False
    assert status["reachable"] is False
    assert "ANTHROPIC_BASE_URL" in status["detail"]


def test_reachable_gateway(env, monkeypatch):
    _set_gateway(monkeypatch, "https://gw.example.com/v1")
    conn = _FakeConnector()
    status = gateway.status(connect=conn)
    assert status == {"configured": True, "reachable": True, "detail": "gw.example.com:443 可达"}
    assert conn.calls == [("gw.example.com", 443)]


@pytest.mark.parametrize(
    "exc, word",
    [
        (ConnectionRefusedError(111, "Connection refused"), "拒绝连接"),
        (socket.gaierror(8, "Name or service not known"), "域名无法解析"),
        (socket.timeout("timed out"), "超时"),
        (OSError(51, "Network is unreachable"), "无法连接"),
    ],
)
def test_unreachable_gateway_causes(env, monkeypatch, exc, word):
    _set_gateway(monkeypatch, "http://gw.example.com:8080/v1")
    status = gateway.status(connect=_FakeConnector(exc))
    assert status["reachable"] is False
    assert word in status["detail"]


def test_loopback_url_gets_container_hint(env, monkeypatch):
    """容器里的 127.0.0.1 是容器自己：实测把宿主机代理写进配置会得到 ECONNREFUSED。"""
    _set_gateway(monkeypatch, "http://127.0.0.1:62819/v1")
    status = gateway.status(connect=_FakeConnector(ConnectionRefusedError(111, "refused")))
    assert "host.docker.internal" in status["detail"]


def test_byok_override_is_probed_instead_of_server_gateway(env, monkeypatch):
    _set_gateway(monkeypatch, "https://server-gw.example.com/v1")
    conn = _FakeConnector()
    status = gateway.status(connect=conn, base_url="http://my-gw.example.com:9000/v1")
    assert status["reachable"] is True
    assert conn.calls == [("my-gw.example.com", 9000)]


def test_status_never_raises_on_garbage_url(env, monkeypatch):
    monkeypatch.setenv("ANTHROPIC_BASE_URL", "not a url")
    monkeypatch.setenv("ANTHROPIC_AUTH_TOKEN", "tok")
    get_settings.cache_clear()
    status = gateway.status()
    assert status["configured"] is True
    assert status["reachable"] is False


@pytest.fixture()
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("ATOMS_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("ATOMS_DAILY_TOKEN_BUDGET", "1000000")
    get_settings.cache_clear()
    from app.main import create_app

    # 保险：任何测试都不得真的调起 SDK——预检失效时这里立刻失败，而不是真跑一个 agent
    from app.agent import runner

    async def _tripwire(**kwargs):
        raise AssertionError("测试里不该真的调用 query()：预检或夹具失效")

    monkeypatch.setattr(runner, "QUERY_FN", _tripwire)
    with TestClient(create_app()) as c:
        yield c
    get_settings.cache_clear()


def _raising(exc):
    def connect(address, timeout):
        raise exc

    return connect


def _sse_frames(text: str) -> list[dict]:
    import json

    return [json.loads(line[len("data: "):]) for line in text.splitlines() if line.startswith("data: ")]


def test_health_reports_gateway_status(client, monkeypatch):
    _set_gateway(monkeypatch, "https://gw.example.com/v1")
    monkeypatch.setattr(gateway, "_tcp_connect", _FakeConnector())
    body = client.get("/api/health").json()
    assert body["ok"] is True
    assert body["gateway"]["reachable"] is True


def test_chat_refuses_fast_when_gateway_unreachable(client, monkeypatch):
    """实测网关配错时 CLI 会重试约 3 分钟才报错——预检让它变成即时、明确的提示。"""
    _set_gateway(monkeypatch, "https://gw.example.com/v1")
    monkeypatch.setattr(
        gateway, "_tcp_connect", _raising(ConnectionRefusedError(111, "refused"))
    )
    pid = client.post("/api/projects", json={"name": "预检"}).json()["id"]
    r = client.post(f"/api/projects/{pid}/chat", json={"message": "做个页面"})
    assert r.status_code == 200
    frames = _sse_frames(r.text)
    assert len(frames) == 1
    assert frames[0]["type"] == "RUN_ERROR"
    assert "模型网关" in frames[0]["message"] and "gw.example.com" in frames[0]["message"]
    # 未开跑：不落用户消息、不占并发、不留运行态
    conn = db.get_conn()
    n = conn.execute("SELECT COUNT(*) AS c FROM messages WHERE project_id=?", (pid,)).fetchone()["c"]
    conn.close()
    assert n == 0
    from app.runs import RUNS

    assert pid not in RUNS


def test_chat_probes_byok_gateway_instead(client, monkeypatch):
    _set_gateway(monkeypatch, "https://gw.example.com/v1")
    monkeypatch.setattr(gateway, "_tcp_connect", _raising(socket.gaierror(8, "nx")))
    pid = client.post("/api/projects", json={"name": "预检 BYOK"}).json()["id"]
    r = client.post(
        f"/api/projects/{pid}/chat",
        json={"message": "x", "byok": {"base_url": "http://my-gw.example.com:9000/v1", "token": "k"}},
    )
    frames = _sse_frames(r.text)
    assert frames[-1]["type"] == "RUN_ERROR"
    assert "my-gw.example.com" in frames[-1]["message"]


def test_chat_proceeds_when_gateway_reachable(client, monkeypatch, tmp_path):
    """预检通过时不拦截：请求正常进入运行态（由假 query 立即完成）。"""
    from app.agent import runner
    from app.runs import RUNS

    RUNS.clear()
    _set_gateway(monkeypatch, "https://gw.example.com/v1")
    monkeypatch.setattr(gateway, "_tcp_connect", _FakeConnector())
    monkeypatch.setattr(runner, "QUERY_FN", lambda **kw: _fake_query())
    pid = client.post("/api/projects", json={"name": "预检通过"}).json()["id"]
    r = client.post(f"/api/projects/{pid}/chat", json={"message": "x"})
    frames = _sse_frames(r.text)
    assert frames[-1]["type"] == "RUN_FINISHED"
    RUNS.clear()


async def _fake_query():
    from fakes import ResultMessage

    yield ResultMessage(result="完成", usage={"input_tokens": 1})
