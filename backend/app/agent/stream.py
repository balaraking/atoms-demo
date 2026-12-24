"""StreamAssembler：SDK 消息流 → 语义事件（Task 1 名集）。

处理两类输入：
- ``StreamEvent``（token 级流，include_partial_messages=True 时出现）：
  按 message_start / content_block_start / content_block_delta /
  content_block_stop / message_stop 状态机组装 agent.text.* /
  agent.thinking.* 事件。
- 完整消息（AssistantMessage / UserMessage / ResultMessage 等）：
  由 ``_normalize`` 展开为语义事件。

关键坑位（生产模式参照，代码新写）：
- **快照去重**：流式已发送的文本，随后的完整 AssistantMessage 会重复
  携带同一段文本——按 ``_streamed`` 标志跳过其 Text/Thinking 块，只保留
  工具块。AssistantMessage 可能先于 content_block_stop 到达，所以它
  **不重置** turn 状态（否则挂起的 block stop 会丢 END 事件）。
- **乱序**：delta 可能先于 block_start 到达——懒开块，补发 start。
- **一个文本块一条消息**：messageId 按文本块（content_block index）分配，而不是
  按整次 API 响应分配。同一次响应里可能有多个文本块（输出被截断时，工具调用
  后面常跟一个空文本块）；共用 id 会让前端多出一条永远等不到 END 的重复消息。
- **message_stop 兜底**：为未显式 stop 的块补 END。
- **subagent 归因**：``Agent``/``Task`` 工具调用记 ``tool_use_id →
  subagent_type`` 表；其后续 ``parent_tool_use_id`` 命中的消息事件
  payload 附 ``agent`` 字段（主会话不带）。
"""

from __future__ import annotations

import json
import re
from typing import Any
from uuid import uuid4

# 忽略的控制帧（SDK init/status/hook 事件：非内容）
_IGNORED_CLASSES = frozenset({"SystemMessage", "HookEventMessage"})
_SUBAGENT_TOOLS = frozenset({"Agent", "Task"})
# 从流式 input_json_delta 里尽早提取目标字段（如 file_path），写大文件时不必等 25s 完整消息才看到文件名
_PARTIAL_HINT_RE = re.compile(
    r'"(?P<key>file_path|path|pattern|subagent_type|url|query)"\s*:\s*"(?P<val>(?:[^"\\]|\\.)*)"'
)


def _new_message_id() -> str:
    return uuid4().hex


def _extract_partial_hint(buf: str) -> dict[str, str] | None:
    m = _PARTIAL_HINT_RE.search(buf)
    if not m:
        return None
    try:
        val = json.loads(f'"{m.group("val")}"')
    except (TypeError, ValueError):
        val = m.group("val")
    if isinstance(val, str) and val:
        return {m.group("key"): val}
    return None


def _as_text(value: Any) -> str:
    """ToolResult content 可能是 str 或 [{type:text,text:...}] 部件列表。"""
    if value is None:
        return ""
    if isinstance(value, str):
        return value
    if isinstance(value, list):
        parts: list[str] = []
        for part in value:
            if isinstance(part, dict) and isinstance(part.get("text"), str):
                parts.append(part["text"])
            elif isinstance(part, str):
                parts.append(part)
        return "".join(parts)
    try:
        return json.dumps(value, ensure_ascii=False)
    except (TypeError, ValueError):
        return str(value)


def _to_jsonable(value: Any) -> Any:
    if value is None or isinstance(value, (str, int, float, bool, list, dict)):
        return value
    try:
        return json.loads(json.dumps(value, default=lambda o: getattr(o, "__dict__", str(o))))
    except (TypeError, ValueError):
        return str(value)


class StreamAssembler:
    def __init__(self) -> None:
        self._text_msg_ids: dict[int, str] = {}  # 文本块 index -> messageId
        self._message_id: str | None = None  # 最近打开的文本块 id（乱序 stop 兜底）
        self._open_blocks: dict[int, str] = {}  # index -> "text" | "thinking" | "tool" | "other"
        self._tool_blocks: dict[int, dict[str, Any]] = {}  # index -> {id, name, buf, hinted}
        self._streamed = False
        self._agent_map: dict[str, str] = {}  # tool_use_id -> subagent_type

    # ---- 入口 ----

    def process(self, message: Any) -> list[tuple[str, dict]]:
        cls = type(message).__name__
        if cls == "StreamEvent":
            return self._process_stream_event(message)
        if cls in _IGNORED_CLASSES:
            return []
        if cls == "AssistantMessage":
            # 快照先于 block stop 到达：不重置 turn 状态，只按 _streamed 去重。
            # 子代理消息（有 parent_tool_use_id）从不出现在 StreamEvent 里
            # （流式只覆盖主会话）——绝不能因主会话流过而跳过它们（评审 C2）。
            skip_text = self._streamed and not getattr(message, "parent_tool_use_id", None)
            return self._normalize_assistant(message, skip_text=skip_text)
        if cls == "ResultMessage":
            return self._normalize_result(message)
        return self._normalize_other(message)

    # ---- StreamEvent 处理 ----

    def _process_stream_event(self, message: Any) -> list[tuple[str, dict]]:
        event = getattr(message, "event", None)
        if not isinstance(event, dict):
            return []
        etype = event.get("type")

        if etype == "message_start":
            # 新流式 turn：在此（而非 message_stop）重置状态，晚到的上一轮
            # block stop 不会孤儿化。
            self._text_msg_ids = {}
            self._message_id = _new_message_id()
            self._open_blocks = {}
            self._tool_blocks = {}
            self._streamed = False
            return []

        if etype == "content_block_start":
            return self._on_block_start(event)
        if etype == "content_block_delta":
            return self._on_block_delta(event)
        if etype == "content_block_stop":
            return self._on_block_stop(event)
        if etype == "message_stop":
            return self._close_open_blocks()
        return []

    def _open_text(self, index: int) -> str:
        """取/建该文本块自己的 messageId，并记为最近打开的文本块。"""
        mid = self._text_msg_ids.get(index)
        if mid is None:
            mid = _new_message_id()
            self._text_msg_ids[index] = mid
        self._message_id = mid
        return mid

    def _on_block_start(self, event: dict) -> list[tuple[str, dict]]:
        index = int(event.get("index") or 0)
        block = event.get("content_block") or {}
        kind = block.get("type")
        if kind == "thinking":
            self._open_blocks[index] = "thinking"
            self._streamed = True
            return [("agent.thinking.start", {})]
        if kind == "text":
            self._open_blocks[index] = "text"
            self._streamed = True
            return [(
                "agent.text.start",
                {"message_id": self._open_text(index), "role": "assistant"},
            )]
        if kind == "tool_use":
            tool_use_id = str(block.get("id") or "")
            tool_name = str(block.get("name") or "tool")
            self._open_blocks[index] = "tool"
            if tool_use_id:
                self._tool_blocks[index] = {
                    "id": tool_use_id,
                    "name": tool_name,
                    "buf": "",
                    "hinted": False,
                }
                return [(
                    "tool.streaming.start",
                    {"tool_use_id": tool_use_id, "tool_name": tool_name},
                )]
            return []
        self._open_blocks[index] = "other"
        return []

    def _on_block_delta(self, event: dict) -> list[tuple[str, dict]]:
        index = int(event.get("index") or 0)
        delta = event.get("delta") or {}
        delta_type = delta.get("type")
        kind = self._open_blocks.get(index)
        out: list[tuple[str, dict]] = []

        if delta_type == "thinking_delta" or kind == "thinking":
            text = delta.get("thinking")
            if not text:
                return []
            if kind != "thinking":
                self._open_blocks[index] = "thinking"
                self._streamed = True
                out.append(("agent.thinking.start", {}))
            out.append(("agent.thinking.delta", {"delta": text}))
            return out

        if delta_type == "text_delta" or kind == "text":
            text = delta.get("text")
            if not text:
                return []
            if kind != "text":
                self._open_blocks[index] = "text"
                self._streamed = True
                out.append((
                    "agent.text.start",
                    {"message_id": self._open_text(index), "role": "assistant"},
                ))
            message_id = self._text_msg_ids.get(index) or self._open_text(index)
            out.append(("agent.text.delta", {"message_id": message_id, "delta": text}))
            return out

        if delta_type == "input_json_delta" and kind == "tool":
            tb = self._tool_blocks.get(index)
            partial = delta.get("partial_json")
            if tb and not tb["hinted"] and isinstance(partial, str) and partial:
                tb["buf"] = (tb["buf"] + partial)[:1024]
                hint = _extract_partial_hint(tb["buf"])
                if hint:
                    tb["hinted"] = True
                    return [(
                        "tool.streaming.args",
                        {"tool_use_id": tb["id"], "tool_input": hint},
                    )]
            return []

        return []

    def _on_block_stop(self, event: dict) -> list[tuple[str, dict]]:
        index = int(event.get("index") or 0)
        kind = self._open_blocks.pop(index, None)
        if kind == "text":
            # 优先用该块自己的 id；乱序（stop 先于 start）时退回最近打开的文本块
            message_id = self._text_msg_ids.pop(index, None) or self._message_id or _new_message_id()
            return [("agent.text.end", {"message_id": message_id})]
        if kind == "thinking":
            return [("agent.thinking.end", {})]
        if kind == "tool":
            self._tool_blocks.pop(index, None)
            return []
        return []

    def _close_open_blocks(self) -> list[tuple[str, dict]]:
        out: list[tuple[str, dict]] = []
        for index in sorted(self._open_blocks):
            kind = self._open_blocks.pop(index)
            if kind == "text":
                message_id = self._text_msg_ids.pop(index, None) or self._message_id or _new_message_id()
                out.append(("agent.text.end", {"message_id": message_id}))
            elif kind == "thinking":
                out.append(("agent.thinking.end", {}))
        return out

    # ---- 完整消息处理 ----

    def _agent_of(self, message: Any) -> str | None:
        parent = getattr(message, "parent_tool_use_id", None)
        if not parent:
            return None
        return self._agent_map.get(str(parent))

    def _normalize_assistant(
        self, message: Any, *, skip_text: bool
    ) -> list[tuple[str, dict]]:
        agent = self._agent_of(message)
        out: list[tuple[str, dict]] = []
        for block in getattr(message, "content", None) or []:
            name = type(block).__name__

            if name in ("TextBlock", "ThinkingBlock"):
                if skip_text:
                    continue  # 已随流式发送
                payload: dict[str, Any] = {}
                if agent:
                    payload["agent"] = agent
                if name == "ThinkingBlock":
                    thinking = getattr(block, "thinking", None)
                    if not thinking:
                        thinking = getattr(block, "text", "") or ""
                    out.append(("agent.thinking.start", dict(payload)))
                    out.append(("agent.thinking.delta", {**payload, "delta": str(thinking)}))
                    out.append(("agent.thinking.end", dict(payload)))
                else:
                    out.append((
                        "agent.message",
                        {**payload, "role": "assistant", "text": str(getattr(block, "text", "") or "")},
                    ))

            elif name == "ToolUseBlock":
                tool_name = getattr(block, "name", None) or "tool"
                tool_input = _to_jsonable(getattr(block, "input", None))
                payload = {
                    "tool_use_id": str(getattr(block, "id", None) or ""),
                    "tool_name": tool_name,
                    "tool_input": tool_input,
                }
                if agent:
                    payload["agent"] = agent
                # 归因表：Agent/Task 调用 → 后续 parent 消息的 agent 字段
                if tool_name in _SUBAGENT_TOOLS and isinstance(tool_input, dict):
                    subagent_type = tool_input.get("subagent_type")
                    if subagent_type:
                        self._agent_map[str(getattr(block, "id", "") or "")] = str(subagent_type)
                out.append(("tool.started", payload))

        return out

    def _normalize_other(self, message: Any) -> list[tuple[str, dict]]:
        agent = self._agent_of(message)
        out: list[tuple[str, dict]] = []
        cls = type(message).__name__

        if cls == "UserMessage":
            for block in getattr(message, "content", None) or []:
                if type(block).__name__ == "ToolResultBlock":
                    payload = {
                        "tool_use_id": str(getattr(block, "tool_use_id", None) or ""),
                        "is_error": bool(getattr(block, "is_error", False)),
                        "content": _as_text(getattr(block, "content", None)),
                    }
                    if agent:
                        payload["agent"] = agent
                    out.append(("tool.completed", payload))
            return out

        return out

    def _normalize_result(self, message: Any) -> list[tuple[str, dict]]:
        return [(
            "agent.result",
            {
                "subtype": getattr(message, "subtype", None),
                "result": getattr(message, "result", None),
                "usage": _to_jsonable(getattr(message, "usage", None)),
                "total_cost_usd": getattr(message, "total_cost_usd", None),
                "session_id": getattr(message, "session_id", None),
            },
        )]
