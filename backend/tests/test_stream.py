"""StreamAssembler 测试：假 SDK 消息对象驱动（不依赖 claude_agent_sdk）。"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

from app.agent.stream import StreamAssembler


# ---- 假 SDK 消息形状（字段名对齐 claude-agent-sdk 公开文档） ----

@dataclass
class StreamEvent:
    event: dict


@dataclass
class TextBlock:
    text: str


@dataclass
class ThinkingBlock:
    thinking: str = ""
    text: str = ""


@dataclass
class ToolUseBlock:
    id: str
    name: str
    input: dict


@dataclass
class ToolResultBlock:
    tool_use_id: str
    content: Any
    is_error: bool = False


@dataclass
class AssistantMessage:
    content: list
    parent_tool_use_id: str | None = None


@dataclass
class UserMessage:
    content: list
    parent_tool_use_id: str | None = None


@dataclass
class ResultMessage:
    subtype: str = "success"
    result: str = ""
    usage: dict = field(default_factory=dict)
    total_cost_usd: float | None = None
    session_id: str | None = None


@dataclass
class SystemMessage:
    subtype: str = "init"
    data: dict = field(default_factory=dict)


@dataclass
class HookEventMessage:
    pass


def se(event_type: str, **kw: Any) -> StreamEvent:
    return StreamEvent({"type": event_type, **kw})


def evtypes(events: list[tuple[str, dict]]) -> list[str]:
    return [t for t, _ in events]


def stream_text(a: StreamAssembler, text: str) -> None:
    """完整流一段文本（含首尾）。"""
    a.process(se("message_start"))
    a.process(se("content_block_start", index=0, content_block={"type": "text"}))
    a.process(se("content_block_delta", index=0, delta={"type": "text_delta", "text": text}))
    a.process(se("content_block_stop", index=0))
    a.process(se("message_stop"))


# ---- 流式周期 ----

def test_text_stream_full_cycle():
    a = StreamAssembler()
    out: list[tuple[str, dict]] = []
    for m in [
        se("message_start"),
        se("content_block_start", index=0, content_block={"type": "text"}),
        se("content_block_delta", index=0, delta={"type": "text_delta", "text": "你"}),
        se("content_block_delta", index=0, delta={"type": "text_delta", "text": "好"}),
        se("content_block_stop", index=0),
        se("message_stop"),
    ]:
        out += a.process(m)
    assert evtypes(out) == [
        "agent.text.start", "agent.text.delta", "agent.text.delta", "agent.text.end",
    ]
    start_payload = dict(out[0][1])
    assert start_payload["message_id"] and start_payload["role"] == "assistant"
    assert out[1][1]["delta"] == "你"
    assert out[3][1]["message_id"] == start_payload["message_id"]


def test_thinking_stream():
    a = StreamAssembler()
    out: list[tuple[str, dict]] = []
    for m in [
        se("message_start"),
        se("content_block_start", index=0, content_block={"type": "thinking"}),
        se("content_block_delta", index=0, delta={"type": "thinking_delta", "thinking": "嗯"}),
        se("content_block_stop", index=0),
        se("message_stop"),
    ]:
        out += a.process(m)
    assert evtypes(out) == ["agent.thinking.start", "agent.thinking.delta", "agent.thinking.end"]
    assert out[1][1]["delta"] == "嗯"


# ---- 快照去重（AssistantMessage 与流式文本二选一） ----

def test_snapshot_dedup_after_stream():
    a = StreamAssembler()
    stream_text(a, "你好")
    out = a.process(AssistantMessage(content=[
        TextBlock("你好"),
        ToolUseBlock("t1", "Write", {"file_path": "a.js"}),
    ]))
    assert evtypes(out) == ["tool.started"]  # 文本已流式发送，快照只补工具
    assert out[0][1]["tool_name"] == "Write"
    assert out[0][1]["tool_use_id"] == "t1"


def test_new_message_start_resets_streamed_flag():
    a = StreamAssembler()
    stream_text(a, "A")
    a.process(se("message_start"))  # 新 turn
    out = a.process(AssistantMessage(content=[TextBlock("B")]))
    assert evtypes(out) == ["agent.message"]
    assert out[0][1]["text"] == "B"


def test_assistant_message_without_prior_stream_emits_text():
    out = StreamAssembler().process(AssistantMessage(content=[TextBlock("hi")]))
    assert evtypes(out) == ["agent.message"]
    assert out[0][1]["text"] == "hi"


def test_assistant_thinking_block_emits_triple():
    out = StreamAssembler().process(AssistantMessage(content=[ThinkingBlock(thinking="嗯")]))
    assert evtypes(out) == ["agent.thinking.start", "agent.thinking.delta", "agent.thinking.end"]
    assert out[1][1]["delta"] == "嗯"


# ---- 乱序与兜底 ----

def test_out_of_order_delta_lazy_opens():
    a = StreamAssembler()
    out = a.process(se("content_block_delta", index=0, delta={"type": "text_delta", "text": "x"}))
    assert evtypes(out) == ["agent.text.start", "agent.text.delta"]


def test_message_stop_closes_open_blocks():
    a = StreamAssembler()
    out: list[tuple[str, dict]] = []
    out += a.process(se("message_start"))
    out += a.process(se("content_block_start", index=0, content_block={"type": "text"}))
    out += a.process(se("content_block_delta", index=0, delta={"type": "text_delta", "text": "x"}))
    out += a.process(se("message_stop"))
    assert evtypes(out) == ["agent.text.start", "agent.text.delta", "agent.text.end"]


# ---- 忽略类 ----

def test_system_and_hook_messages_are_ignored():
    assert StreamAssembler().process(SystemMessage()) == []
    assert StreamAssembler().process(HookEventMessage()) == []


# ---- 完整消息 normalize ----

def test_user_message_tool_result():
    out = StreamAssembler().process(UserMessage(content=[ToolResultBlock("t1", "ok")]))
    assert evtypes(out) == ["tool.completed"]
    assert out[0][1]["tool_use_id"] == "t1"
    assert out[0][1]["content"] == "ok"
    assert out[0][1]["is_error"] is False


def test_user_message_tool_result_content_parts_flattened():
    out = StreamAssembler().process(UserMessage(content=[
        ToolResultBlock("t1", [{"type": "text", "text": "部分1"}, {"type": "text", "text": "部分2"}]),
    ]))
    assert out[0][1]["content"] == "部分1部分2"


def test_user_message_text_ignored():
    assert StreamAssembler().process(UserMessage(content=[TextBlock("x")])) == []


def test_result_message():
    out = StreamAssembler().process(ResultMessage(
        subtype="success", result="完成", usage={"input_tokens": 5}, total_cost_usd=0.01,
    ))
    assert evtypes(out) == ["agent.result"]
    assert out[0][1]["result"] == "完成"
    assert out[0][1]["usage"]["input_tokens"] == 5
    assert out[0][1]["subtype"] == "success"


# ---- subagent 归因 ----

def test_agent_tool_use_records_subagent_attribution():
    a = StreamAssembler()
    out = a.process(AssistantMessage(content=[
        ToolUseBlock("t1", "Agent", {"subagent_type": "alex", "prompt": "去实现"}),
    ]))
    assert evtypes(out) == ["tool.started"]

    out2 = a.process(AssistantMessage(content=[TextBlock("写文件")], parent_tool_use_id="t1"))
    assert evtypes(out2) == ["agent.message"]
    assert out2[0][1]["agent"] == "alex"

    out3 = a.process(AssistantMessage(content=[
        ToolUseBlock("t2", "Write", {"file_path": "a.js"}),
    ], parent_tool_use_id="t1"))
    assert out3[0][1]["agent"] == "alex"

    out4 = a.process(AssistantMessage(content=[TextBlock("主会话")]))
    assert "agent" not in out4[0][1]


def test_task_tool_name_also_registers_attribution():
    a = StreamAssembler()
    a.process(AssistantMessage(content=[ToolUseBlock("t9", "Task", {"subagent_type": "bob"})]))
    out = a.process(AssistantMessage(content=[TextBlock("设计")], parent_tool_use_id="t9"))
    assert out[0][1]["agent"] == "bob"


def test_tool_result_agent_attribution():
    a = StreamAssembler()
    a.process(AssistantMessage(content=[ToolUseBlock("t1", "Agent", {"subagent_type": "emma"})]))
    out = a.process(UserMessage(content=[ToolResultBlock("t1", "报告")], parent_tool_use_id="t1"))
    assert out[0][1]["agent"] == "emma"


# ---- 多文本块：每个文本块是独立消息 ----

def test_two_text_blocks_in_one_api_message_get_distinct_ids():
    """输出被截断的响应末尾常跟一个空文本块：同一响应里的两个文本块若共用
    messageId，前端会新增一条永远收不到 END 的重复空消息（闪烁光标空气泡）。"""
    a = StreamAssembler()
    out: list[tuple[str, dict]] = []
    for m in [
        se("message_start"),
        se("content_block_start", index=0, content_block={"type": "thinking"}),
        se("content_block_delta", index=0, delta={"type": "thinking_delta", "thinking": "想"}),
        se("content_block_stop", index=0),
        se("content_block_start", index=1, content_block={"type": "text"}),
        se("content_block_delta", index=1, delta={"type": "text_delta", "text": "先写入口"}),
        se("content_block_stop", index=1),
        se("content_block_start", index=2, content_block={"type": "tool_use", "id": "c1", "name": "Write", "input": {}}),
        se("content_block_stop", index=2),
        se("content_block_start", index=3, content_block={"type": "text"}),
        se("content_block_stop", index=3),
        se("message_stop"),
    ]:
        out += a.process(m)
    texts = [(t, p.get("message_id")) for t, p in out if t.startswith("agent.text.")]
    assert [t for t, _ in texts] == [
        "agent.text.start", "agent.text.delta", "agent.text.end",  # index 1
        "agent.text.start", "agent.text.end",  # index 3（空块）
    ]
    first, second = texts[0][1], texts[3][1]
    assert first and second and first != second
    assert texts[1][1] == first and texts[2][1] == first
    assert texts[4][1] == second


def test_tool_use_streams_start_and_early_file_path_hint():
    """写大文件时在流式 input_json_delta 刚出现 file_path 就发出提示，避免长时间停在'思考中'。"""
    a = StreamAssembler()
    out: list[tuple[str, dict]] = []
    for m in [
        se("message_start"),
        se("content_block_start", index=0, content_block={"type": "tool_use", "id": "tu_1", "name": "Write", "input": {}}),
        se("content_block_delta", index=0, delta={"type": "input_json_delta", "partial_json": '{"file_path": "./index.'}),
        se("content_block_delta", index=0, delta={"type": "input_json_delta", "partial_json": 'html", "content": "<html>...'}),
        se("content_block_delta", index=0, delta={"type": "input_json_delta", "partial_json": '</html>"}'}),
        se("content_block_stop", index=0),
        se("message_stop"),
    ]:
        out += a.process(m)
    assert evtypes(out) == ["tool.streaming.start", "tool.streaming.args"]
    assert out[0][1] == {"tool_use_id": "tu_1", "tool_name": "Write"}
    assert out[1][1] == {"tool_use_id": "tu_1", "tool_input": {"file_path": "./index.html"}}

