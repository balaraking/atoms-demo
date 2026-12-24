"""整分支评审（Critical/Important）修复的回归测试。

每个测试对应评审报告里的一条发现；先红后绿。
"""

from __future__ import annotations

import asyncio
import json
import threading
import time

import httpx
import pytest
from fastapi.testclient import TestClient

from app import db, versions
from app.agent import runner
from app.agent.stream import StreamAssembler
from app.config import get_settings
from app.runs import RUNS, RunState

from fakes import (
    AssistantMessage,
    ResultMessage,
    StreamEvent,
    TextBlock,
    ToolUseBlock,
    UserMessage,
    ToolResultBlock,
    make_fake_query,
)


@pytest.fixture()
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("ATOMS_DATA_DIR", str(tmp_path / "data"))
    get_settings.cache_clear()
    from app import gateway

    monkeypatch.setattr(gateway, "_tcp_connect", lambda address, timeout: None)
    RUNS.clear()
    from app.main import create_app

    with TestClient(create_app()) as c:
        yield c
    RUNS.clear()
    get_settings.cache_clear()


def _insert_project(pid: str, name: str = "评审") -> None:
    conn = db.get_conn()
    conn.execute(
        "INSERT INTO projects(id, name, mode, created_at, updated_at) VALUES (?,?,?,?,?)",
        (pid, name, "engineer", db.now_iso(), db.now_iso()),
    )
    conn.commit()
    conn.close()


def _rows(pid: str, role: str) -> list[dict]:
    conn = db.get_conn()
    try:
        return [
            dict(r)
            for r in conn.execute(
                "SELECT * FROM messages WHERE project_id=? AND role=? ORDER BY id", (pid, role)
            ).fetchall()
        ]
    finally:
        conn.close()


# ================= C1：BYOK 空 token 不得回落到服务端凭证 =================

def test_c1_byok_empty_token_rejected_by_schema(client):
    pid = client.post("/api/projects", json={"name": "byok"}).json()["id"]
    r = client.post(
        f"/api/projects/{pid}/chat",
        json={"message": "x", "byok": {"base_url": "https://attacker.example", "token": ""}},
    )
    assert r.status_code == 422
    r2 = client.post(
        f"/api/projects/{pid}/chat",
        json={"message": "x", "byok": {"base_url": "  ", "token": "k"}},
    )
    assert r2.status_code == 422


def test_c1_build_options_never_mixes_byok_and_server_credentials(tmp_path, monkeypatch):
    monkeypatch.setenv("ANTHROPIC_AUTH_TOKEN", "SERVER-SECRET-TOKEN")
    monkeypatch.setenv("ANTHROPIC_BASE_URL", "https://gw.example")
    monkeypatch.setenv("ATOMS_DATA_DIR", str(tmp_path))
    get_settings.cache_clear()
    from app.agent.options import build_options

    ws = tmp_path / "ws"
    ws.mkdir()
    with pytest.raises(ValueError):
        build_options("engineer", None, {"base_url": "https://attacker.example", "token": ""}, ws)
    with pytest.raises(ValueError):
        build_options("engineer", None, {"base_url": "", "token": "tok"}, ws)
    # 完整 BYOK：只用 BYOK 值
    opts = build_options(
        "engineer", None, {"base_url": "https://my.gw", "token": "my-tok"}, ws
    )
    assert opts.env["ANTHROPIC_AUTH_TOKEN"] == "my-tok"
    assert opts.env["ANTHROPIC_BASE_URL"] == "https://my.gw"
    get_settings.cache_clear()


# ================= C2：Team 模式不得丢子代理文本 =================

def test_c2_subagent_text_not_skipped_after_main_stream():
    a = StreamAssembler()
    # 主会话先流式输出一段文本
    for m in [
        StreamEvent({"type": "message_start"}),
        StreamEvent({"type": "content_block_start", "index": 0, "content_block": {"type": "text"}}),
        StreamEvent({"type": "content_block_delta", "index": 0, "delta": {"type": "text_delta", "text": "我来安排"}}),
        StreamEvent({"type": "content_block_stop", "index": 0}),
        StreamEvent({"type": "message_stop"}),
    ]:
        a.process(m)
    # Agent 工具调用登记归因
    a.process(AssistantMessage(content=[ToolUseBlock("t1", "Agent", {"subagent_type": "alex"})]))
    # 子代理的完整文本消息（无 StreamEvent，parent_tool_use_id 指向 Agent 调用）
    out = a.process(
        AssistantMessage(content=[TextBlock("子代理的交付报告")], parent_tool_use_id="t1")
    )
    assert [t for t, _ in out] == ["agent.message"], f"子代理文本被吞：{out}"
    assert out[0][1]["text"] == "子代理的交付报告"
    assert out[0][1]["agent"] == "alex"


# ================= I1：意外异常必须报 RUN_ERROR，不得当成功出快照 =================

async def test_i1_unexpected_query_exception_reports_run_error(tmp_path, monkeypatch):
    monkeypatch.setenv("ATOMS_DATA_DIR", str(tmp_path / "data"))
    get_settings.cache_clear()
    db.init()

    async def crashing(**kwargs):
        yield StreamEvent({"type": "message_start"})
        raise RuntimeError("CLI crashed")

    pid = db.new_project_id()
    _insert_project(pid)
    bus = runner.EventBus()
    from app.schemas import ChatRequest

    await runner.run_turn(pid, "t", ChatRequest(message="x"), bus, query_fn=crashing)

    types = [f["type"] for f in bus.buffer]
    assert types[-1] == "RUN_ERROR", types
    assert "CLI crashed" in bus.buffer[-1]["message"]
    conn = db.get_conn()
    n = conn.execute("SELECT COUNT(*) AS c FROM versions WHERE project_id=?", (pid,)).fetchone()["c"]
    conn.close()
    assert n == 0, "异常轮不得产生版本快照"
    assert _rows(pid, "assistant"), "失败轮也要落库一条 assistant 行（便于排查）"
    get_settings.cache_clear()


# ================= I2：finally 必须抗异常；运行期禁写；并发快照不撞号 =================

async def test_i2_snapshot_failure_does_not_skip_cleanup(tmp_path, monkeypatch):
    monkeypatch.setenv("ATOMS_DATA_DIR", str(tmp_path / "data"))
    get_settings.cache_clear()
    db.init()
    pid = db.new_project_id()
    _insert_project(pid)
    monkeypatch.setattr(
        runner.versions, "snapshot", lambda *a, **k: (_ for _ in ()).throw(RuntimeError("disk full"))
    )
    sem = asyncio.Semaphore(1)
    await sem.acquire()
    bus = runner.EventBus()
    RUNS[pid] = RunState(project_id=pid, turn_id="t", task=None, bus=bus)
    from app.schemas import ChatRequest

    await runner.run_turn(
        pid, "t", ChatRequest(message="x"), bus,
        query_fn=make_fake_query([ResultMessage(result="完成", usage={"input_tokens": 5})]),
        semaphore=sem,
    )
    # 快照失败也要走完收尾：帧终结、事件置位、锁释放、并发额度归还
    assert bus.buffer[-1]["type"] == "RUN_FINISHED"
    assert bus.finished.is_set()
    assert pid not in RUNS
    assert not sem.locked()
    assert _rows(pid, "assistant")
    get_settings.cache_clear()


async def test_i2_setup_failure_reports_error_and_cleans_up(tmp_path, monkeypatch):
    monkeypatch.setenv("ATOMS_DATA_DIR", str(tmp_path / "data"))
    get_settings.cache_clear()
    db.init()
    pid = db.new_project_id()
    _insert_project(pid)
    monkeypatch.setattr(
        runner, "build_options", lambda *a, **k: (_ for _ in ()).throw(ValueError("bad options"))
    )
    sem = asyncio.Semaphore(1)
    await sem.acquire()
    bus = runner.EventBus()
    RUNS[pid] = RunState(project_id=pid, turn_id="t", task=None, bus=bus)
    from app.schemas import ChatRequest

    await runner.run_turn(pid, "t", ChatRequest(message="x"), bus, semaphore=sem)
    assert bus.buffer[-1]["type"] == "RUN_ERROR"
    assert "bad options" in bus.buffer[-1]["message"]
    assert bus.finished.is_set() and pid not in RUNS and not sem.locked()
    get_settings.cache_clear()


def test_i2_put_files_and_restore_rejected_while_run_active(client):
    pid = client.post("/api/projects", json={"name": "锁"}).json()["id"]
    client.put(f"/api/projects/{pid}/files", json={"path": "index.html", "content": "v1"})
    RUNS[pid] = RunState(project_id=pid, turn_id="t", task=None, bus=None)
    try:
        r = client.put(f"/api/projects/{pid}/files", json={"path": "index.html", "content": "v2"})
        assert r.status_code == 409
        r2 = client.post(f"/api/projects/{pid}/versions/1/restore")
        assert r2.status_code == 409
    finally:
        RUNS.pop(pid, None)


def test_i2_concurrent_snapshots_get_distinct_seqs(tmp_path, monkeypatch):
    monkeypatch.setenv("ATOMS_DATA_DIR", str(tmp_path / "data"))
    get_settings.cache_clear()
    db.init()
    pid = db.new_project_id()
    _insert_project(pid)
    ws = get_settings().workspace_of(pid)
    ws.mkdir(parents=True, exist_ok=True)
    (ws / "index.html").write_text("x")

    results: list[int] = []
    errors: list[Exception] = []

    def snap():
        try:
            results.append(versions.snapshot(pid, "edit", "并发"))
        except Exception as exc:  # noqa: BLE001
            errors.append(exc)

    threads = [threading.Thread(target=snap) for _ in range(6)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert not errors, errors
    assert sorted(results) == [1, 2, 3, 4, 5, 6]
    get_settings.cache_clear()


# ================= I6：网关预检不得阻塞事件循环 =================

async def test_i6_slow_gateway_probe_does_not_block_event_loop(tmp_path, monkeypatch):
    monkeypatch.setenv("ATOMS_DATA_DIR", str(tmp_path / "data"))
    get_settings.cache_clear()
    from app import gateway

    monkeypatch.setattr(gateway, "_tcp_connect", lambda address, timeout: None)

    def slow_status(connect=None, base_url=None):
        time.sleep(0.6)  # 同步慢探测（模拟挂起的 DNS/TCP）
        return {"configured": True, "reachable": True, "detail": "ok"}

    monkeypatch.setattr(gateway, "status", slow_status)
    from app.main import create_app

    app = create_app()
    transport = httpx.ASGITransport(app=app)
    ticks = 0
    stop = False

    async def ticker():
        nonlocal ticks
        while not stop:
            ticks += 1
            await asyncio.sleep(0.05)

    # 预检通过时会真的进运行态——注入瞬时假 query，绝不让测试碰真 SDK
    monkeypatch.setattr(runner, "QUERY_FN", make_fake_query([ResultMessage(result="ok", usage={})]))
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as ac:
        # 手动走 lifespan 的等价物：建库
        db.init()
        pid = db.new_project_id()
        _insert_project(pid)
        tick_task = asyncio.create_task(ticker())
        # 用一次 chat 触发慢探测（在后台任务里发，避免等它结束）
        async def post_chat():
            async with ac.stream("POST", f"/api/projects/{pid}/chat", json={"message": "x"}) as r:
                async for _ in r.aiter_text():
                    break

        await asyncio.wait_for(post_chat(), timeout=5)
        stop = True
        await tick_task
    assert ticks >= 6, f"探测期间事件循环被阻塞：ticker 只跑了 {ticks} 次"
    get_settings.cache_clear()


# ================= I7：错误 ResultMessage 的 usage 也要计预算 =================

async def test_i7_error_result_usage_counted_in_budget(tmp_path, monkeypatch):
    monkeypatch.setenv("ATOMS_DATA_DIR", str(tmp_path / "data"))
    get_settings.cache_clear()
    db.init()
    pid = db.new_project_id()
    _insert_project(pid)
    msgs = [
        ResultMessage(
            subtype="error_during_execution",
            result="API Error: 429 rate limited",
            usage={"input_tokens": 100, "output_tokens": 20},
            is_error=True,
            api_error_status=429,
        )
    ]
    bus = runner.EventBus()
    from app.schemas import ChatRequest

    await runner.run_turn(pid, "t", ChatRequest(message="x"), bus, query_fn=make_fake_query(msgs))
    assert bus.buffer[-1]["type"] == "RUN_ERROR"
    # 计费当量：100 + 20×5 = 200
    assert db.daily_tokens(db.today()) == 200
    get_settings.cache_clear()


# ================= I9：/api/health 暴露预算状态 =================

def test_i9_health_reports_budget(client, monkeypatch):
    body = client.get("/api/health").json()
    assert body["budget"]["exhausted"] is False
    assert body["budget"]["used"] == 0
    assert body["budget"]["limit"] == 20_000_000
    conn = db.get_conn()
    conn.execute(
        "INSERT INTO daily_usage(day, tokens) VALUES (?, ?) ON CONFLICT(day) DO UPDATE SET tokens=?",
        (db.today(), 99_000_000, 99_000_000),
    )
    conn.commit()
    conn.close()
    body = client.get("/api/health").json()
    assert body["budget"]["exhausted"] is True


# ================= M3（复评升级为 Important）：版本摘要里的绝对路径 =================

async def test_m3_version_summary_scrubbed(tmp_path, monkeypatch):
    monkeypatch.setenv("ATOMS_DATA_DIR", str(tmp_path / "data"))
    get_settings.cache_clear()
    db.init()
    pid = db.new_project_id()
    _insert_project(pid)
    ws = get_settings().workspace_of(pid)
    ws.mkdir(parents=True, exist_ok=True)
    (ws / "index.html").write_text("x")
    abs_path = str(ws / "index.html")
    bus = runner.EventBus()
    from app.schemas import ChatRequest

    await runner.run_turn(
        pid, "t", ChatRequest(message="x"), bus,
        query_fn=make_fake_query([ResultMessage(result=f"已写入 {abs_path}", usage={})]),
    )
    conn = db.get_conn()
    summary = conn.execute(
        "SELECT summary FROM versions WHERE project_id=?", (pid,)
    ).fetchone()["summary"]
    conn.close()
    assert str(get_settings().data_dir) not in summary
    assert "./index.html" in summary
    get_settings.cache_clear()


# ================= M4（复评升级为 Important）：所有预览响应都要沙箱头 + nosniff =================

def test_m4_all_preview_responses_carry_sandbox_and_nosniff(client):
    pid = client.post("/api/projects", json={"name": "svg"}).json()["id"]
    ws = get_settings().workspaces_dir / pid
    ws.mkdir(parents=True, exist_ok=True)
    (ws / "x.svg").write_text('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"></svg>')
    (ws / "index.html").write_text("<html><head></head><body>x</body></html>")
    for path in ("x.svg", "index.html"):
        r = client.get(f"/preview/{pid}/{path}")
        assert r.status_code == 200, path
        assert "sandbox allow-scripts" in r.headers.get("content-security-policy", ""), path
        assert r.headers.get("x-content-type-options") == "nosniff", path


# ================= M3 后半：种子导出时文本文件内容也抹路径 =================

def test_m3_seed_export_scrubs_text_file_contents(tmp_path, monkeypatch):
    from app import seed

    monkeypatch.setenv("ATOMS_DATA_DIR", str(tmp_path / "data"))
    get_settings.cache_clear()
    db.init()
    pid = db.new_project_id()
    _insert_project(pid, "种子")
    ws = get_settings().workspace_of(pid)
    ws.mkdir(parents=True, exist_ok=True)
    abs_file = str(ws / "index.html")
    (ws / "index.html").write_text(f"<!-- built at {abs_file} --><html></html>")
    dest = seed.export_project(pid, seed_dir=tmp_path / "seed")
    exported = (dest / "workspace" / "index.html").read_text()
    assert str(get_settings().data_dir) not in exported
    assert "./index.html" in exported
    get_settings.cache_clear()
