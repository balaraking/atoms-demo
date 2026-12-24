"""AguiEncoder 对拍测试：每个产出的帧都能被 ag-ui-protocol SDK 模型解析。"""

from __future__ import annotations

import pytest
from ag_ui.core import events as E

from app.agent.agui import AguiEncoder, new_id

# 帧类型 → ag_ui SDK 模型类（对拍表）
TYPE_TO_MODEL = {
    "RUN_STARTED": E.RunStartedEvent,
    "RUN_FINISHED": E.RunFinishedEvent,
    "RUN_ERROR": E.RunErrorEvent,
    "TEXT_MESSAGE_START": E.TextMessageStartEvent,
    "TEXT_MESSAGE_CONTENT": E.TextMessageContentEvent,
    "TEXT_MESSAGE_END": E.TextMessageEndEvent,
    "TEXT_MESSAGE_CHUNK": E.TextMessageChunkEvent,
    "TOOL_CALL_START": E.ToolCallStartEvent,
    "TOOL_CALL_ARGS": E.ToolCallArgsEvent,
    "TOOL_CALL_END": E.ToolCallEndEvent,
    "TOOL_CALL_RESULT": E.ToolCallResultEvent,
    "REASONING_START": E.ReasoningStartEvent,
    "REASONING_MESSAGE_START": E.ReasoningMessageStartEvent,
    "REASONING_MESSAGE_CONTENT": E.ReasoningMessageContentEvent,
    "REASONING_MESSAGE_END": E.ReasoningMessageEndEvent,
    "REASONING_END": E.ReasoningEndEvent,
    "CUSTOM": E.CustomEvent,
    "SUBAGENT_STARTED": E.SubagentStartedEvent,
    "SUBAGENT_FINISHED": E.SubagentFinishedEvent,
}


def enc() -> AguiEncoder:
    return AguiEncoder(thread_id="thread-1", run_id="run-1")


def valid(frame: dict):
    """对拍：帧必须能被 ag_ui SDK 模型解析。"""
    model = TYPE_TO_MODEL[frame["type"]]
    return model.model_validate(frame)


def first(semantic: str, payload: dict) -> dict:
    return enc().encode(semantic, payload)[0]


# ---- 语义事件 → 帧类型（名集全覆盖） ----

@pytest.mark.parametrize(
    "semantic,payload,expected_type",
    [
        ("task.started", {"mode": "team", "model": "g1"}, "RUN_STARTED"),
        ("task.completed", {"summary": "done", "version_seq": 3}, "RUN_FINISHED"),
        ("task.failed", {"error": {"message": "boom"}, "code": "api"}, "RUN_ERROR"),
        ("agent.text.start", {"message_id": "m1", "role": "assistant"}, "TEXT_MESSAGE_START"),
        ("agent.text.delta", {"message_id": "m1", "delta": "hi"}, "TEXT_MESSAGE_CONTENT"),
        ("agent.text.end", {"message_id": "m1"}, "TEXT_MESSAGE_END"),
        ("agent.thinking.start", {}, "REASONING_START"),
        ("agent.thinking.delta", {"delta": "hmm"}, "REASONING_MESSAGE_CONTENT"),
        ("agent.thinking.end", {}, "REASONING_MESSAGE_END"),
        ("agent.message", {"role": "assistant", "text": "hello"}, "TEXT_MESSAGE_START"),
        ("tool.started", {"tool_use_id": "t1", "tool_name": "Write", "tool_input": {"file_path": "a.js"}}, "TOOL_CALL_START"),
        ("tool.completed", {"tool_use_id": "t1", "is_error": False, "content": "ok"}, "TOOL_CALL_RESULT"),
        ("files.changed", {"changed": ["index.html"]}, "CUSTOM"),
        ("stage", {"agent": "alex", "stage": "start"}, "SUBAGENT_STARTED"),
        ("stage", {"agent": "alex", "stage": "done"}, "SUBAGENT_FINISHED"),
        ("stage", {"agent": "mike", "stage": "check"}, "CUSTOM"),
        ("usage.updated", {"usage": {"input_tokens": 10}}, "CUSTOM"),
        ("agent.result", {"subtype": "success", "result": "ok", "usage": {}}, "CUSTOM"),
    ],
)
def test_semantic_maps_to_frame_type(semantic, payload, expected_type):
    e = enc()
    if semantic == "agent.text.delta":
        # 稳态映射：先 START 再 delta（无 START 的乱序行为另测）
        e.encode("agent.text.start", {"message_id": payload["message_id"], "role": "assistant"})
    frames = e.encode(semantic, payload)
    assert frames, f"{semantic} 产出了空帧列表"
    assert frames[0]["type"] == expected_type


@pytest.mark.parametrize(
    "semantic,payload",
    [
        ("task.started", {"mode": "team", "model": "g1"}),
        ("task.completed", {"summary": "done"}),
        ("task.failed", {"error": {"message": "boom"}, "code": "api"}),
        ("agent.text.start", {"message_id": "m1", "role": "assistant"}),
        ("agent.text.delta", {"message_id": "m1", "delta": "hi"}),
        ("agent.text.end", {"message_id": "m1"}),
        ("agent.thinking.start", {}),
        ("agent.thinking.delta", {"delta": "hmm"}),
        ("agent.thinking.end", {}),
        ("agent.message", {"role": "assistant", "text": "hello"}),
        ("tool.started", {"tool_use_id": "t1", "tool_name": "Write", "tool_input": {"file_path": "a.js"}}),
        ("tool.completed", {"tool_use_id": "t1", "is_error": True, "content": "nope"}),
        ("files.changed", {"changed": ["index.html", "src/app.js"]}),
        ("stage", {"agent": "alex", "stage": "start"}),
        ("stage", {"agent": "alex", "stage": "done"}),
        ("usage.updated", {"usage": {"input_tokens": 10}}),
        ("agent.result", {"subtype": "success", "result": "ok"}),
    ],
)
def test_every_frame_validates_against_agui_sdk(semantic, payload):
    for frame in enc().encode(semantic, payload):
        valid(frame)  # 不抛异常即通过


# ---- 关键行为 ----

def test_run_events_carry_thread_and_run_id():
    frame = first("task.started", {"mode": "engineer"})
    m = valid(frame)
    assert m.thread_id == "thread-1" and m.run_id == "run-1"
    assert frame["mode"] == "engineer"  # 附加属性


def test_text_message_start_carries_agent_extra():
    frame = first("agent.text.start", {"message_id": "m1", "role": "assistant", "agent": "alex"})
    m = valid(frame)
    assert m.model_extra.get("agent") == "alex"


def test_run_finished_carries_result():
    frame = first("task.completed", {"summary": "done", "version_seq": 3, "cost_usd": 0.02})
    m = valid(frame)
    assert m.result["version_seq"] == 3


def test_files_changed_custom_shape():
    frame = first("files.changed", {"changed": ["index.html"]})
    m = valid(frame)
    assert m.name == "files.changed"
    assert m.value == {"changed": ["index.html"]}


def test_unknown_semantic_falls_back_to_custom():
    frames = enc().encode("something.weird", {"x": 1})
    assert frames == [{"type": "CUSTOM", "name": "something.weird", "value": {"x": 1}}]


def test_out_of_order_delta_synthesizes_start():
    frames = enc().encode("agent.text.delta", {"message_id": "m9", "delta": "x"})
    assert [f["type"] for f in frames] == ["TEXT_MESSAGE_START", "TEXT_MESSAGE_CONTENT"]
    assert frames[0]["messageId"] == "m9"
    valid(frames[0]); valid(frames[1])


def test_tool_start_triple_and_parent_message_threading():
    e = enc()
    msg_frames = e.encode("agent.message", {"role": "assistant", "text": "我来写文件"})
    mid = msg_frames[0]["messageId"]
    frames = e.encode("tool.started", {"tool_use_id": "t1", "tool_name": "Write", "tool_input": {"file_path": "a.js"}})
    assert [f["type"] for f in frames] == ["TOOL_CALL_START", "TOOL_CALL_ARGS", "TOOL_CALL_END"]
    assert frames[0]["parentMessageId"] == mid  # 关联到触发它的消息
    assert frames[1]["delta"]  # ARGS 带 tool_input JSON
    for f in frames:
        valid(f)
    result = e.encode("tool.completed", {"tool_use_id": "t1", "is_error": False, "content": "ok"})[0]
    assert result["type"] == "TOOL_CALL_RESULT" and result["toolCallId"] == "t1"
    valid(result)


def test_thinking_message_id_consistency():
    e = enc()
    s = e.encode("agent.thinking.start", {})[0]
    rid = s["messageId"]
    d = e.encode("agent.thinking.delta", {"delta": "hmm"})[0]
    end_frames = e.encode("agent.thinking.end", {})
    assert d["messageId"] == rid
    assert all(f["messageId"] == rid for f in end_frames)
    assert [f["type"] for f in end_frames] == ["REASONING_MESSAGE_END", "REASONING_END"]


def test_stage_start_done_share_subagent_run_id():
    e = enc()
    s = e.encode("stage", {"agent": "alex", "stage": "start"})[0]
    f = e.encode("stage", {"agent": "alex", "stage": "done"})[0]
    assert s["type"] == "SUBAGENT_STARTED" and s["name"] == "alex"
    assert f["type"] == "SUBAGENT_FINISHED"
    assert s["subagentRunId"] == f["subagentRunId"]
    valid(s); valid(f)


def test_agent_message_generates_fresh_ids():
    e = enc()
    a = e.encode("agent.message", {"role": "assistant", "text": "a"})[0]
    b = e.encode("agent.message", {"role": "assistant", "text": "b"})[0]
    assert a["messageId"] != b["messageId"]


def test_new_id_is_unique_hex():
    assert new_id() != new_id()
    assert len(new_id()) == 32


def test_invalid_role_defaults_to_assistant():
    frames = enc().encode("agent.message", {"role": "weird", "text": "x"})
    assert frames[0]["role"] == "assistant"


def test_run_error_message_and_code():
    frame = first("task.failed", {"error": {"message": "quota"}, "code": "429"})
    m = valid(frame)
    assert m.message == "quota" and m.code == "429"


def test_stage_done_carries_name_extra():
    """SUBAGENT_FINISHED 的协议模型没有 name 字段——作为额外属性带上，前端据此标注（评审 I8）。"""
    e = enc()
    e.encode("stage", {"agent": "alex", "stage": "start"})
    frame = e.encode("stage", {"agent": "alex", "stage": "done"})[0]
    assert frame["type"] == "SUBAGENT_FINISHED"
    assert frame["name"] == "alex"
    valid(frame)  # 附加属性不影响协议模型校验


def test_tool_streaming_then_tool_started_does_not_duplicate_start():
    e = enc()
    f1 = e.encode("tool.streaming.start", {"tool_use_id": "tu1", "tool_name": "Write"})
    f2 = e.encode("tool.streaming.args", {"tool_use_id": "tu1", "tool_input": {"file_path": "index.html"}})
    f3 = e.encode("tool.started", {"tool_use_id": "tu1", "tool_name": "Write", "tool_input": {"file_path": "index.html", "content": "<html/>"}})
    all_frames = f1 + f2 + f3
    assert [f["type"] for f in all_frames] == [
        "TOOL_CALL_START",
        "TOOL_CALL_ARGS",
        "TOOL_CALL_ARGS",
        "TOOL_CALL_END",
    ]
    for f in all_frames:
        valid(f)

