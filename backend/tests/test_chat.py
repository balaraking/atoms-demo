"""chat 编排核心测试：SSE 帧、落库、断连解耦、Stop、日 token 预算。"""

from __future__ import annotations

import asyncio
import json
import time

import pytest
from fastapi.testclient import TestClient

from app import chat, db
from app.agent import runner
from app.agent.runner import EventBus
from app.config import get_settings
from app.runs import RUNS, RunState

from fakes import (
    AssistantMessage,
    ResultMessage,
    StreamEvent,
    TextBlock,
    ToolResultBlock,
    ToolUseBlock,
    UserMessage,
    make_fake_query,
)


# ---- 测试用消息序列（覆盖：文本流+Write 工具+Agent 阶段+subagent 归因+结果） ----

def happy_messages() -> list:
    return [
        StreamEvent({"type": "message_start"}),
        StreamEvent({"type": "content_block_start", "index": 0, "content_block": {"type": "text"}}),
        StreamEvent({"type": "content_block_delta", "index": 0, "delta": {"type": "text_delta", "text": "我来写文件"}}),
        StreamEvent({"type": "content_block_stop", "index": 0}),
        StreamEvent({"type": "message_stop"}),
        AssistantMessage(content=[
            ToolUseBlock("t1", "Write", {"file_path": "index.html", "content": "<html>"}),
            ToolUseBlock("t2", "Agent", {"subagent_type": "alex", "prompt": "实现"}),
        ]),
        UserMessage(content=[ToolResultBlock("t1", "ok")]),
        UserMessage(content=[ToolResultBlock("t2", "alex 的完成报告")], parent_tool_use_id="t2"),
        AssistantMessage(content=[TextBlock("文件已写好")], parent_tool_use_id="t2"),
        ResultMessage(subtype="success", result="完成", usage={"input_tokens": 100, "output_tokens": 50}, total_cost_usd=0.0),
    ]


def parse_frames(body: str) -> list[dict]:
    return [json.loads(line[len("data: "):]) for line in body.splitlines() if line.startswith("data: ")]


def db_rows(pid: str, role: str | None = None) -> list[dict]:
    conn = db.get_conn()
    try:
        if role is None:
            rows = conn.execute("SELECT * FROM messages WHERE project_id=? ORDER BY id", (pid,)).fetchall()
        else:
            rows = conn.execute(
                "SELECT * FROM messages WHERE project_id=? AND role=? ORDER BY id", (pid, role)
            ).fetchall()
        return [dict(r) for r in rows]
    finally:
        conn.close()


@pytest.fixture()
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("ATOMS_DATA_DIR", str(tmp_path / "data"))
    get_settings.cache_clear()
    monkeypatch.setattr(runner, "QUERY_FN", make_fake_query(happy_messages()))
    RUNS.clear()
    # 网关预检永不真的走网络：chat 测试只验证预检之后的逻辑
    from app import gateway

    monkeypatch.setattr(gateway, "_tcp_connect", lambda address, timeout: None)
    from app.main import create_app

    with TestClient(create_app()) as c:
        yield c
    RUNS.clear()
    get_settings.cache_clear()


def make_project(client: TestClient) -> str:
    return client.post("/api/projects", json={"name": "聊天测试"}).json()["id"]


def chat_ok(client: TestClient, pid: str, **body) -> tuple[int, str]:
    payload = {"message": "做个贪吃蛇", **body}
    r = client.post(f"/api/projects/{pid}/chat", json=payload)
    return r.status_code, r.text


# ---- ① SSE 帧序与头 ----

def test_chat_returns_sse_frames(client):
    pid = make_project(client)
    code, body = chat_ok(client, pid)
    assert code == 200
    frames = parse_frames(body)
    assert frames[0]["type"] == "RUN_STARTED"
    assert frames[-1]["type"] == "RUN_FINISHED"
    types = [f["type"] for f in frames]
    assert "TEXT_MESSAGE_START" in types and "TOOL_CALL_START" in types


def test_chat_sse_headers(client):
    pid = make_project(client)
    r = client.post(f"/api/projects/{pid}/chat", json={"message": "x"})
    assert r.headers["content-type"].startswith("text/event-stream")
    assert r.headers["cache-control"] == "no-cache"
    assert r.headers["x-accel-buffering"] == "no"


def test_chat_frames_validate_against_agui(client):
    from ag_ui.core import events as E

    type_map = {
        "TEXT_MESSAGE_START": E.TextMessageStartEvent,
        "TEXT_MESSAGE_CONTENT": E.TextMessageContentEvent,
        "TEXT_MESSAGE_END": E.TextMessageEndEvent,
        "TOOL_CALL_START": E.ToolCallStartEvent,
        "TOOL_CALL_ARGS": E.ToolCallArgsEvent,
        "TOOL_CALL_END": E.ToolCallEndEvent,
        "TOOL_CALL_RESULT": E.ToolCallResultEvent,
        "RUN_STARTED": E.RunStartedEvent,
        "RUN_FINISHED": E.RunFinishedEvent,
        "CUSTOM": E.CustomEvent,
        "SUBAGENT_STARTED": E.SubagentStartedEvent,
        "SUBAGENT_FINISHED": E.SubagentFinishedEvent,
    }
    pid = make_project(client)
    _, body = chat_ok(client, pid)
    for frame in parse_frames(body):
        type_map[frame["type"]].model_validate(frame)


# ---- ④⑤ files.changed 与 stage ----

def test_files_changed_frame_after_write(client):
    pid = make_project(client)
    _, body = chat_ok(client, pid)
    files_frames = [f for f in parse_frames(body) if f.get("name") == "files.changed"]
    assert files_frames, "Write 工具后应出现 files.changed"
    assert "index.html" in files_frames[0]["value"]["changed"]


def test_agent_tool_emits_subagent_stage_frames(client):
    pid = make_project(client)
    _, body = chat_ok(client, pid)
    frames = parse_frames(body)
    started = [f for f in frames if f["type"] == "SUBAGENT_STARTED"]
    finished = [f for f in frames if f["type"] == "SUBAGENT_FINISHED"]
    assert started and started[0]["name"] == "alex"
    assert finished
    assert started[0]["subagentRunId"] == finished[0]["subagentRunId"]


# ---- ② 落库 ----

def test_user_and_assistant_rows_persisted(client):
    pid = make_project(client)
    _, body = chat_ok(client, pid)
    users = db_rows(pid, "user")
    assists = db_rows(pid, "assistant")
    assert len(users) == 1 and users[0]["content"] == "做个贪吃蛇"
    assert len(assists) == 1
    row = assists[0]
    frames = parse_frames(body)
    events = json.loads(row["events_json"])
    assert events == runner.compact_frames(frames)  # 落库=线上帧的压缩等价形（回放语义一致）
    assert row["duration_ms"] is not None and row["duration_ms"] >= 0
    assert row["model"] is None  # 未指定模型
    assert json.loads(row["usage_json"] or "{}")["input_tokens"] == 100


def test_run_finished_carries_version_seq(client):
    pid = make_project(client)
    _, body = chat_ok(client, pid)
    result = parse_frames(body)[-1]["result"]
    assert result.get("version_seq") == 1  # generate 快照
    versions = client.get(f"/api/projects/{pid}").json()["versions"]
    assert versions and versions[0]["source"] == "generate"


# ---- 落库帧压缩（真实一轮曾落 34135 帧 / 3.87MB，97% 是逐 token 思维增量） ----

def test_persisted_events_merge_consecutive_deltas(tmp_path, monkeypatch):
    monkeypatch.setenv("ATOMS_DATA_DIR", str(tmp_path / "data"))
    get_settings.cache_clear()
    db.init()
    many = [
        StreamEvent({"type": "message_start"}),
        StreamEvent({"type": "content_block_start", "index": 0, "content_block": {"type": "thinking"}}),
        StreamEvent({"type": "content_block_delta", "index": 0, "delta": {"type": "thinking_delta", "thinking": "先"}}),
        StreamEvent({"type": "content_block_delta", "index": 0, "delta": {"type": "thinking_delta", "thinking": "想"}}),
        StreamEvent({"type": "content_block_delta", "index": 0, "delta": {"type": "thinking_delta", "thinking": "清楚"}}),
        StreamEvent({"type": "content_block_stop", "index": 0}),
        StreamEvent({"type": "content_block_start", "index": 1, "content_block": {"type": "text"}}),
        StreamEvent({"type": "content_block_delta", "index": 1, "delta": {"type": "text_delta", "text": "你"}}),
        StreamEvent({"type": "content_block_delta", "index": 1, "delta": {"type": "text_delta", "text": "好"}}),
        StreamEvent({"type": "content_block_stop", "index": 1}),
        StreamEvent({"type": "message_stop"}),
        ResultMessage(result="你好", usage={}),
    ]
    monkeypatch.setattr(runner, "QUERY_FN", make_fake_query(many))
    pid = db.new_project_id()
    conn = db.get_conn()
    conn.execute(
        "INSERT INTO projects(id, name, mode, created_at, updated_at) VALUES (?,?,?,?,?)",
        (pid, "压缩", "engineer", db.now_iso(), db.now_iso()),
    )
    conn.commit()
    conn.close()

    bus = EventBus()
    from app.schemas import ChatRequest

    asyncio.run(runner.run_turn(pid, "t", ChatRequest(message="hi"), bus))
    # 线上流：逐 token 原样（实时打字机效果）
    live_deltas = [f for f in bus.buffer if f["type"] == "REASONING_MESSAGE_CONTENT"]
    assert [f["delta"] for f in live_deltas] == ["先", "想", "清楚"]
    # 落库：同一条消息的连续增量合并
    events = json.loads(db_rows(pid, "assistant")[0]["events_json"])
    reasoning = [f for f in events if f["type"] == "REASONING_MESSAGE_CONTENT"]
    assert len(reasoning) == 1 and reasoning[0]["delta"] == "先想清楚"
    texts = [f for f in events if f["type"] == "TEXT_MESSAGE_CONTENT"]
    assert len(texts) == 1 and texts[0]["delta"] == "你好"
    # 合并后正文一字不少：全量拼接等价
    assert "".join(f.get("delta", "") for f in events) == "".join(f.get("delta", "") for f in bus.buffer)
    get_settings.cache_clear()


def test_compact_frames_keeps_order_and_other_frames():
    frames = [
        {"type": "RUN_STARTED"},
        {"type": "TEXT_MESSAGE_CONTENT", "messageId": "a", "delta": "1"},
        {"type": "TEXT_MESSAGE_CONTENT", "messageId": "a", "delta": "2"},
        {"type": "TOOL_CALL_START", "toolCallId": "t"},
        {"type": "TEXT_MESSAGE_CONTENT", "messageId": "a", "delta": "3"},  # 被工具帧隔开：不跨帧合并
        {"type": "TEXT_MESSAGE_CONTENT", "messageId": "b", "delta": "x"},  # 另一条消息：不合并
    ]
    compacted = runner.compact_frames(frames)
    assert [f["type"] for f in compacted] == [
        "RUN_STARTED", "TEXT_MESSAGE_CONTENT", "TOOL_CALL_START",
        "TEXT_MESSAGE_CONTENT", "TEXT_MESSAGE_CONTENT",
    ]
    assert [f["delta"] for f in compacted if f["type"] == "TEXT_MESSAGE_CONTENT"] == ["12", "3", "x"]
    # 不改入参（线上订阅者持有的仍是原帧）
    assert frames[1]["delta"] == "1"


def test_run_status_endpoint_is_lightweight(client):
    pid = make_project(client)
    r = client.get(f"/api/projects/{pid}/run")
    assert r.status_code == 200
    assert r.json() == {"active": False, "turn_id": None}
    RUNS[pid] = RunState(project_id=pid, turn_id="t-live", task=None, bus=None)
    assert client.get(f"/api/projects/{pid}/run").json() == {"active": True, "turn_id": "t-live"}
    RUNS.pop(pid, None)


def test_run_stream_returns_204_when_idle_and_404_when_missing(client):
    assert client.get("/api/projects/nope/run/stream").status_code == 404
    pid = make_project(client)
    assert client.get(f"/api/projects/{pid}/run/stream").status_code == 204


def test_run_stream_replays_buffered_frames_and_tails_to_completion(client):
    pid = make_project(client)
    bus = EventBus()
    bus.publish({"type": "RUN_STARTED", "threadId": pid, "runId": "r1"})
    bus.publish({"type": "TEXT_MESSAGE_START", "messageId": "m1"})
    bus.publish({"type": "TEXT_MESSAGE_CONTENT", "messageId": "m1", "delta": "正在"})
    bus.publish({"type": "TEXT_MESSAGE_CONTENT", "messageId": "m1", "delta": "构建"})
    bus.publish({"type": "RUN_FINISHED", "threadId": pid, "runId": "r1", "result": {}})
    bus.finished.set()
    RUNS[pid] = RunState(project_id=pid, turn_id="r1", task=None, bus=bus)
    try:
        r = client.get(f"/api/projects/{pid}/run/stream")
        assert r.status_code == 200
        frames = parse_frames(r.text)
        assert frames[0]["type"] == "RUN_STARTED"
        assert frames[-1]["type"] == "RUN_FINISHED"
        contents = [f["delta"] for f in frames if f["type"] == "TEXT_MESSAGE_CONTENT"]
        assert contents == ["正在构建"]
    finally:
        RUNS.pop(pid, None)


async def test_incremental_files_snapshot_emitted_after_write_completes(tmp_path, monkeypatch):
    monkeypatch.setenv("ATOMS_DATA_DIR", str(tmp_path / "data"))
    get_settings.cache_clear()
    db.init()
    pid = db.new_project_id()
    ws = get_settings().workspace_of(pid)
    ws.mkdir(parents=True, exist_ok=True)
    conn = db.get_conn()
    conn.execute(
        "INSERT INTO projects(id, name, mode, created_at, updated_at) VALUES (?,?,?,?,?)",
        (pid, "实时文件", "engineer", db.now_iso(), db.now_iso()),
    )
    conn.commit()
    conn.close()

    async def write_two_files(*, prompt: str, options):
        yield AssistantMessage(content=[ToolUseBlock("t1", "Write", {"file_path": "index.html", "content": "<h1>hi</h1>"})])
        (ws / "index.html").write_text("<h1>hi</h1>", encoding="utf-8")
        yield UserMessage(content=[ToolResultBlock("t1", "ok")])
        yield AssistantMessage(content=[ToolUseBlock("t2", "Write", {"file_path": "style.css", "content": "body{}"})])
        (ws / "style.css").write_text("body{}", encoding="utf-8")
        yield UserMessage(content=[ToolResultBlock("t2", "ok")])
        yield ResultMessage(result="done", usage={})

    monkeypatch.setattr(runner, "QUERY_FN", write_two_files)
    bus = EventBus()
    from app.schemas import ChatRequest

    await runner.run_turn(pid, "t", ChatRequest(message="hi"), bus)
    snapshots = [
        f["value"]["files"]
        for f in bus.buffer
        if f.get("type") == "CUSTOM" and f.get("name") == "files.changed" and "files" in (f.get("value") or {})
    ]
    assert snapshots == [["index.html"], ["index.html", "style.css"]]
    get_settings.cache_clear()


# ---- 隐私：日志对公网可见，不得出现服务器本机绝对路径 ----

async def test_frames_never_leak_absolute_workspace_path(tmp_path, monkeypatch):
    """Terminal 面板对任何访客可见：绝对路径会暴露 /Users/<用户名>/… 与目录结构。"""
    monkeypatch.setenv("ATOMS_DATA_DIR", str(tmp_path / "data"))
    get_settings.cache_clear()
    db.init()
    pid = db.new_project_id()
    ws = get_settings().workspace_of(pid)
    conn = db.get_conn()
    conn.execute(
        "INSERT INTO projects(id, name, mode, created_at, updated_at) VALUES (?,?,?,?,?)",
        (pid, "隐私", "engineer", db.now_iso(), db.now_iso()),
    )
    conn.commit()
    conn.close()
    abs_index = str(ws / "index.html")
    abs_other = str(get_settings().data_dir / "atoms.db")
    messages = [
        AssistantMessage(content=[ToolUseBlock("t1", "Write", {"file_path": abs_index, "content": "x"})]),
        UserMessage(content=[ToolResultBlock("t1", f"File created successfully at: {abs_index}")]),
        ResultMessage(result=f"已写入 {abs_index}；数据库在 {abs_other}", usage={}),
    ]
    monkeypatch.setattr(runner, "QUERY_FN", make_fake_query(messages))

    bus = EventBus()
    from app.schemas import ChatRequest

    await runner.run_turn(pid, "t", ChatRequest(message="hi"), bus)

    wire = json.dumps(bus.buffer, ensure_ascii=False)
    assert str(get_settings().data_dir) not in wire
    assert str(ws) not in wire
    # 仍保留可读的相对形式
    assert "index.html" in wire and "atoms.db" in wire
    assert "./index.html" in wire

    row = db_rows(pid, "assistant")[0]
    assert str(get_settings().data_dir) not in row["content"]
    assert "./index.html" in row["content"]
    get_settings.cache_clear()


# ---- 回放保真：帧带原始时间，而不是回放时刻 ----

async def test_frames_carry_original_timestamp(tmp_path, monkeypatch):
    monkeypatch.setenv("ATOMS_DATA_DIR", str(tmp_path / "data"))
    get_settings.cache_clear()
    db.init()
    monkeypatch.setattr(runner, "QUERY_FN", make_fake_query(happy_messages()))
    pid = db.new_project_id()
    conn = db.get_conn()
    conn.execute(
        "INSERT INTO projects(id, name, mode, created_at, updated_at) VALUES (?,?,?,?,?)",
        (pid, "时间戳", "engineer", db.now_iso(), db.now_iso()),
    )
    conn.commit()
    conn.close()
    bus = EventBus()
    from app.schemas import ChatRequest

    before_ms = int(time.time() * 1000) - 5000
    await runner.run_turn(pid, "t", ChatRequest(message="hi"), bus)
    after_ms = int(time.time() * 1000) + 5000
    assert len(bus.buffer) > 5
    for frame in bus.buffer:
        # AG-UI 协议：timestamp 是整数 epoch 毫秒
        assert isinstance(frame["timestamp"], int)
        assert before_ms <= frame["timestamp"] <= after_ms
    # 单调不减
    stamps = [f["timestamp"] for f in bus.buffer]
    assert stamps == sorted(stamps)
    # 逐帧仍过协议模型校验
    from ag_ui.core import events as E

    E.RunStartedEvent.model_validate(bus.buffer[0])
    E.RunFinishedEvent.model_validate(bus.buffer[-1])
    get_settings.cache_clear()


# ---- ③ 断连解耦（单元级：无订阅者 run 照常完成并落库） ----

async def test_run_turn_survives_without_subscribers(tmp_path, monkeypatch):
    monkeypatch.setenv("ATOMS_DATA_DIR", str(tmp_path / "data"))
    get_settings.cache_clear()
    from app.main import create_app  # noqa: F401  触发 lifespan 建库
    db.init()
    monkeypatch.setattr(runner, "QUERY_FN", make_fake_query(happy_messages()))

    pid = db.new_project_id()
    db.get_conn().execute(
        "INSERT INTO projects(id, name, mode, created_at, updated_at) VALUES (?,?,?,?,?)",
        (pid, "断连", "engineer", db.now_iso(), db.now_iso()),
    ).connection.commit()
    from app.schemas import ChatRequest

    req = ChatRequest(message="hi")
    bus = EventBus()
    task = asyncio.create_task(runner.run_turn(pid, "turn-1", req, bus))
    await asyncio.sleep(0.02)  # 客户端早已断开：零订阅者
    assert bus._subscribers == [] if hasattr(bus, "_subscribers") else True
    await task
    rows = db_rows(pid, "assistant")
    assert rows and json.loads(rows[0]["events_json"])[-1]["type"] == "RUN_FINISHED"
    get_settings.cache_clear()


# ---- ⑥ bugfix 上下文 ----

def test_bugfix_request_passes_error_context_to_prompt(client, monkeypatch):
    calls: list[dict] = []
    real = runner.build_prompt

    def spy(*args, **kwargs):
        calls.append(kwargs if kwargs else {"args": args})
        return "PROMPT"

    monkeypatch.setattr(runner, "build_prompt", spy)
    pid = make_project(client)
    ctx = {"errors": [{"message": "x is not defined", "file": "src/app.js", "line": 3}]}
    chat_ok(client, pid, bugfix=True, error_context=ctx)
    assert calls, "build_prompt 未被调用"
    got = calls[0]
    assert got.get("error_context") == ctx or (got.get("args") and ctx in got["args"])
    monkeypatch.setattr(runner, "build_prompt", real)


# ---- ⑦ 并发 ----

def test_second_chat_while_active_409(client):
    pid = make_project(client)
    RUNS[pid] = RunState(project_id=pid, turn_id="t-x", task=None, bus=None)
    code, body = chat_ok(client, pid)
    assert code == 409
    RUNS.pop(pid, None)


def test_semaphore_full_returns_busy_error(client, monkeypatch):
    sem = asyncio.Semaphore(1)
    asyncio.run(_acquire(sem))
    monkeypatch.setattr(chat, "_SEMAPHORE", sem)
    pid = make_project(client)
    code, body = chat_ok(client, pid)
    assert code == 200  # SSE 通道仍 200，帧里报忙碌
    frames = parse_frames(body)
    assert frames[-1]["type"] == "RUN_ERROR"
    assert "忙" in frames[-1]["message"]


async def _acquire(sem: asyncio.Semaphore) -> None:
    await sem.acquire()


def test_chat_unknown_project_404(client):
    r = client.post("/api/projects/nope/chat", json={"message": "x"})
    assert r.status_code == 404


# ---- ⑧ Stop ----

async def test_stop_cancels_and_persists_partial(tmp_path, monkeypatch):
    monkeypatch.setenv("ATOMS_DATA_DIR", str(tmp_path / "data"))
    get_settings.cache_clear()
    db.init()
    RUNS.clear()

    async def slow_query(*, prompt: str, options):
        yield StreamEvent({"type": "message_start"})
        yield StreamEvent({"type": "content_block_start", "index": 0, "content_block": {"type": "text"}})
        await asyncio.sleep(30)  # 永不完成，等待取消
        yield ResultMessage(result="不该到这")

    monkeypatch.setattr(runner, "QUERY_FN", slow_query)
    pid = db.new_project_id()
    conn = db.get_conn()
    conn.execute(
        "INSERT INTO projects(id, name, mode, created_at, updated_at) VALUES (?,?,?,?,?)",
        (pid, "停止", "engineer", db.now_iso(), db.now_iso()),
    )
    conn.commit()
    conn.close()

    from app.schemas import ChatRequest

    req = ChatRequest(message="慢任务")
    bus = EventBus()
    task = asyncio.create_task(runner.run_turn(pid, "turn-2", req, bus))
    RUNS[pid] = RunState(project_id=pid, turn_id="turn-2", task=task, bus=bus)
    await asyncio.sleep(0.05)

    assert await chat.stop_run(pid) is True
    assert pid not in RUNS

    rows = db_rows(pid, "assistant")
    assert rows, "取消后应落库部分事件"
    events = json.loads(rows[0]["events_json"])
    assert events[0]["type"] == "RUN_STARTED"
    assert events[-1]["type"] == "RUN_ERROR"
    assert "取消" in events[-1]["message"]
    # 无版本快照
    conn = db.get_conn()
    n = conn.execute("SELECT COUNT(*) AS c FROM versions WHERE project_id=?", (pid,)).fetchone()["c"]
    conn.close()
    assert n == 0
    assert task.cancelled() or task.done()
    get_settings.cache_clear()


def test_stop_without_active_run_404(client):
    pid = make_project(client)
    assert client.post(f"/api/projects/{pid}/stop").status_code == 404


# ---- ⑨ 日 token 预算 ----

async def test_run_turn_accumulates_daily_tokens(tmp_path, monkeypatch):
    monkeypatch.setenv("ATOMS_DATA_DIR", str(tmp_path / "data"))
    get_settings.cache_clear()
    db.init()
    monkeypatch.setattr(runner, "QUERY_FN", make_fake_query(happy_messages()))
    pid = db.new_project_id()
    conn = db.get_conn()
    conn.execute(
        "INSERT INTO projects(id, name, mode, created_at, updated_at) VALUES (?,?,?,?,?)",
        (pid, "预算", "engineer", db.now_iso(), db.now_iso()),
    )
    conn.commit()
    conn.close()
    from app.schemas import ChatRequest

    await runner.run_turn(pid, "t", ChatRequest(message="x"), EventBus())
    # 计费当量：100 input×1 + 50 output×5 = 350（cost=0 也要计入）
    assert db.daily_tokens(db.today()) == 350
    get_settings.cache_clear()


def _exhaust_budget(monkeypatch, tokens: int = 1000) -> None:
    """把日预算压到极小并记为已用满（不依赖默认预算值）。"""
    monkeypatch.setenv("ATOMS_DAILY_TOKEN_BUDGET", "1000")
    get_settings.cache_clear()
    conn = db.get_conn()
    conn.execute(
        "INSERT INTO daily_usage(day, tokens) VALUES (?, ?) ON CONFLICT(day) DO UPDATE SET tokens=?",
        (db.today(), tokens, tokens),
    )
    conn.commit()
    conn.close()


def test_budget_exhausted_returns_paused_without_run(client, monkeypatch):
    pid = make_project(client)
    _exhaust_budget(monkeypatch)

    code, body = chat_ok(client, pid)
    assert code == 200
    frames = parse_frames(body)
    assert frames[-1]["type"] == "RUN_ERROR"
    assert "演示暂停" in frames[-1]["message"]
    # 未开跑：无新消息行
    assert db_rows(pid) == []


def test_byok_bypasses_budget_and_does_not_consume(client, monkeypatch):
    pid = make_project(client)
    _exhaust_budget(monkeypatch)

    code, body = chat_ok(
        client, pid,
        byok={"base_url": "https://my.gw", "token": "k", "model": "m1"},
    )
    assert code == 200
    frames = parse_frames(body)
    assert frames[-1]["type"] == "RUN_FINISHED"  # 自带 key 不吃熔断
    # byok 不消耗额度
    assert db.daily_tokens(db.today()) == 1000


# ---- 心跳 ----

def test_heartbeat_emitted_when_stream_idle(client, monkeypatch):
    monkeypatch.setattr(chat, "HEARTBEAT_SECONDS", 0.05)
    slow = [
        StreamEvent({"type": "message_start"}),
        StreamEvent({"type": "content_block_start", "index": 0, "content_block": {"type": "text"}}),
        StreamEvent({"type": "content_block_delta", "index": 0, "delta": {"type": "text_delta", "text": "慢"}}),
        StreamEvent({"type": "content_block_stop", "index": 0}),
        StreamEvent({"type": "message_stop"}),
        ResultMessage(result="完", usage={}),
    ]
    monkeypatch.setattr(runner, "QUERY_FN", make_fake_query(slow, delay=0.15))
    pid = make_project(client)
    _, body = chat_ok(client, pid)
    assert ": ping" in body
