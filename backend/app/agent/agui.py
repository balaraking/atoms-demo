"""AG-UI 编码器：内部语义事件 → AG-UI 协议帧（camelCase wire dict）。

按 AG-UI 公开规范（https://docs.ag-ui.com）自研实现。模式参照一套生产
验证过的编码器形态（messageId 状态机、parentMessageId 关联、乱序 START
合成防护），但代码全部新写——参照源为公司私有代码，只学模式不拷源码。

设计要点：
- 纯 dict 构造，运行时不依赖 ag-ui-protocol SDK（对拍只在测试里做）；
- 一个 run 用一个 AguiEncoder 实例：thread_id/run_id 标识本轮，messageId/
  toolCallId/subagentRunId 跨调用关联；
- 语义事件名集见计划 Task 1（task.*/agent.*/tool.*/files.changed/stage/
  usage.updated/agent.result），未知语义落 CUSTOM 兜底。
"""

from __future__ import annotations

import json
from typing import Any
from uuid import uuid4

# AG-UI EventType 值（硬编码，运行时零依赖）
RUN_STARTED = "RUN_STARTED"
RUN_FINISHED = "RUN_FINISHED"
RUN_ERROR = "RUN_ERROR"
TEXT_MESSAGE_START = "TEXT_MESSAGE_START"
TEXT_MESSAGE_CONTENT = "TEXT_MESSAGE_CONTENT"
TEXT_MESSAGE_END = "TEXT_MESSAGE_END"
TOOL_CALL_START = "TOOL_CALL_START"
TOOL_CALL_ARGS = "TOOL_CALL_ARGS"
TOOL_CALL_END = "TOOL_CALL_END"
TOOL_CALL_RESULT = "TOOL_CALL_RESULT"
REASONING_START = "REASONING_START"
REASONING_MESSAGE_START = "REASONING_MESSAGE_START"
REASONING_MESSAGE_CONTENT = "REASONING_MESSAGE_CONTENT"
REASONING_MESSAGE_END = "REASONING_MESSAGE_END"
REASONING_END = "REASONING_END"
CUSTOM = "CUSTOM"
SUBAGENT_STARTED = "SUBAGENT_STARTED"
SUBAGENT_FINISHED = "SUBAGENT_FINISHED"

_ALLOWED_ROLES = frozenset({"user", "assistant", "developer", "system"})


def new_id() -> str:
    return uuid4().hex


def _role(value: Any) -> str:
    return value if value in _ALLOWED_ROLES else "assistant"


def _as_text(value: Any) -> str:
    if value is None:
        return ""
    if isinstance(value, str):
        return value
    return _as_json(value)


def _as_json(value: Any) -> str:
    try:
        return json.dumps(value, ensure_ascii=False)
    except (TypeError, ValueError):
        return json.dumps(str(value), ensure_ascii=False)


def _frame(event_type: str, **fields: Any) -> dict:
    return {"type": event_type, **fields}


def _custom(name: str, value: Any) -> dict:
    return _frame(CUSTOM, name=name, value=value)


class AguiEncoder:
    """把一条语义事件编码为一个或多个 AG-UI 帧。

    状态（跨 encode 调用）：
    - ``last_message_id``：最近的 assistant 消息 id，工具调用经
      ``parentMessageId`` 关联到触发它的消息；
    - ``reasoning_message_id``：思维流消息 id，START/DELTA/END 全程一致；
    - ``_active_text_ids``：已 START 未 END 的文本消息（乱序 delta 防护）；
    - ``_subagent_run_ids``：agent 名 → subagentRunId（start/done 配对）。
    """

    def __init__(self, *, thread_id: str, run_id: str) -> None:
        self.thread_id = thread_id
        self.run_id = run_id
        self.last_message_id: str | None = None
        self.reasoning_message_id: str | None = None
        self._active_text_ids: set[str] = set()
        self._started_tool_ids: set[str] = set()
        self._subagent_run_ids: dict[str, str] = {}

    def encode(self, semantic_type: str, payload: dict[str, Any]) -> list[dict]:
        handler = getattr(self, f"_on_{semantic_type.replace('.', '_')}", None)
        if handler is None:
            return self._on_unknown(semantic_type, payload or {})
        return handler(payload or {})

    # ---- run 生命周期 ----

    def _on_task_started(self, payload: dict[str, Any]) -> list[dict]:
        frame = _frame(RUN_STARTED, threadId=self.thread_id, runId=self.run_id)
        frame.update(payload)  # mode/model 等作为附加属性（协议允许）
        return [frame]

    def _on_task_completed(self, payload: dict[str, Any]) -> list[dict]:
        frame = _frame(
            RUN_FINISHED,
            threadId=self.thread_id,
            runId=self.run_id,
            result=dict(payload),
        )
        return [frame]

    def _on_task_failed(self, payload: dict[str, Any]) -> list[dict]:
        error = payload.get("error")
        message = (
            error.get("message") if isinstance(error, dict) else None
        ) or payload.get("message") or "Task failed."
        frame = _frame(RUN_ERROR, message=str(message))
        code = (error.get("type") if isinstance(error, dict) else None) or payload.get("code")
        if code:
            frame["code"] = str(code)
        if isinstance(error, dict) and error:
            frame["error"] = error
        return [frame]

    # ---- 文本消息 ----

    def _on_agent_message(self, payload: dict[str, Any]) -> list[dict]:
        message_id = new_id()
        self.last_message_id = message_id
        start = _frame(
            TEXT_MESSAGE_START,
            messageId=message_id,
            role=_role(payload.get("role")),
        )
        if "agent" in payload:
            start["agent"] = payload["agent"]
        return [
            start,
            _frame(TEXT_MESSAGE_CONTENT, messageId=message_id, delta=_as_text(payload.get("text"))),
            _frame(TEXT_MESSAGE_END, messageId=message_id),
        ]

    def _on_agent_text_start(self, payload: dict[str, Any]) -> list[dict]:
        message_id = str(payload.get("message_id") or new_id())
        self.last_message_id = message_id
        self._active_text_ids.add(message_id)
        start = _frame(
            TEXT_MESSAGE_START,
            messageId=message_id,
            role=_role(payload.get("role", "assistant")),
        )
        if "agent" in payload:
            start["agent"] = payload["agent"]
        return [start]

    def _on_agent_text_delta(self, payload: dict[str, Any]) -> list[dict]:
        message_id = str(payload.get("message_id") or self.last_message_id or new_id())
        frames: list[dict] = []
        if message_id not in self._active_text_ids:
            # 网关乱序可能先到 delta 后到 START：合成 START 防前端丢 token。
            self._active_text_ids.add(message_id)
            self.last_message_id = message_id
            synthetic = _frame(TEXT_MESSAGE_START, messageId=message_id, role="assistant")
            if "agent" in payload:
                synthetic["agent"] = payload["agent"]
            frames.append(synthetic)
        frames.append(
            _frame(TEXT_MESSAGE_CONTENT, messageId=message_id, delta=_as_text(payload.get("delta")))
        )
        return frames

    def _on_agent_text_end(self, payload: dict[str, Any]) -> list[dict]:
        message_id = str(payload.get("message_id") or self.last_message_id or new_id())
        self._active_text_ids.discard(message_id)
        return [_frame(TEXT_MESSAGE_END, messageId=message_id)]

    # ---- 思维流 ----

    def _on_agent_thinking_start(self, payload: dict[str, Any]) -> list[dict]:
        message_id = str(payload.get("message_id") or new_id())
        self.reasoning_message_id = message_id
        start = _frame(REASONING_START, messageId=message_id)
        msg_start = _frame(REASONING_MESSAGE_START, messageId=message_id, role="reasoning")
        if payload.get("agent"):
            start["agent"] = payload["agent"]
            msg_start["agent"] = payload["agent"]
        return [start, msg_start]

    def _on_agent_thinking_delta(self, payload: dict[str, Any]) -> list[dict]:
        message_id = str(
            payload.get("message_id") or self.reasoning_message_id or new_id()
        )
        self.reasoning_message_id = message_id
        return [
            _frame(
                REASONING_MESSAGE_CONTENT,
                messageId=message_id,
                delta=_as_text(payload.get("delta")),
            )
        ]

    def _on_agent_thinking_end(self, payload: dict[str, Any]) -> list[dict]:
        message_id = str(
            payload.get("message_id") or self.reasoning_message_id or new_id()
        )
        self.reasoning_message_id = None
        return [
            _frame(REASONING_MESSAGE_END, messageId=message_id),
            _frame(REASONING_END, messageId=message_id),
        ]

    # ---- 工具调用 ----

    def _on_tool_streaming_start(self, payload: dict[str, Any]) -> list[dict]:
        tool_call_id = str(payload.get("tool_use_id") or new_id())
        if tool_call_id in self._started_tool_ids:
            return []
        self._started_tool_ids.add(tool_call_id)
        tool_name = str(payload.get("tool_name") or "tool")
        start = _frame(
            TOOL_CALL_START,
            toolCallId=tool_call_id,
            toolCallName=tool_name,
        )
        if self.last_message_id:
            start["parentMessageId"] = self.last_message_id
        if "agent" in payload:
            start["agent"] = payload["agent"]
        return [start]

    def _on_tool_streaming_args(self, payload: dict[str, Any]) -> list[dict]:
        tool_call_id = str(payload.get("tool_use_id") or "")
        if not tool_call_id:
            return []
        return [
            _frame(TOOL_CALL_ARGS, toolCallId=tool_call_id, delta=_as_json(payload.get("tool_input"))),
        ]

    def _on_tool_started(self, payload: dict[str, Any]) -> list[dict]:
        tool_call_id = str(payload.get("tool_use_id") or new_id())
        tool_name = str(payload.get("tool_name") or "tool")
        frames: list[dict] = []
        if tool_call_id not in self._started_tool_ids:
            self._started_tool_ids.add(tool_call_id)
            start = _frame(
                TOOL_CALL_START,
                toolCallId=tool_call_id,
                toolCallName=tool_name,
            )
            if self.last_message_id:
                start["parentMessageId"] = self.last_message_id
            if "agent" in payload:
                start["agent"] = payload["agent"]
            frames.append(start)
        frames.append(
            _frame(TOOL_CALL_ARGS, toolCallId=tool_call_id, delta=_as_json(payload.get("tool_input")))
        )
        frames.append(_frame(TOOL_CALL_END, toolCallId=tool_call_id))
        return frames

    def _on_tool_completed(self, payload: dict[str, Any]) -> list[dict]:
        tool_call_id = str(payload.get("tool_use_id") or new_id())
        frame = _frame(
            TOOL_CALL_RESULT,
            messageId=new_id(),
            toolCallId=tool_call_id,
            content=_as_text(payload.get("content")),
            role="tool",
        )
        if payload.get("is_error"):
            frame["isError"] = True
        return [frame]

    # ---- 自定义语义 ----

    def _on_files_changed(self, payload: dict[str, Any]) -> list[dict]:
        return [_custom("files.changed", payload)]

    def _on_usage_updated(self, payload: dict[str, Any]) -> list[dict]:
        return [_custom("usage.updated", payload)]

    def _on_agent_result(self, payload: dict[str, Any]) -> list[dict]:
        return [_custom("agent.result", payload)]

    def _on_mode_escalated(self, payload: dict[str, Any]) -> list[dict]:
        return [_custom("mode.escalated", payload)]

    def _on_stage(self, payload: dict[str, Any]) -> list[dict]:
        agent = str(payload.get("agent") or "?")
        stage = str(payload.get("stage") or "")
        run_key = str(payload.get("tool_use_id") or agent)
        if stage == "start":
            run_id = new_id()
            self._subagent_run_ids[run_key] = run_id
            frame = _frame(SUBAGENT_STARTED, subagentRunId=run_id, name=agent)
            if payload.get("from_agent"):
                frame["fromAgent"] = str(payload["from_agent"])
            if payload.get("task"):
                frame["task"] = str(payload["task"])
            if payload.get("tool_use_id"):
                frame["toolCallId"] = str(payload["tool_use_id"])
            return [frame]
        if stage == "done":
            run_id = self._subagent_run_ids.pop(run_key, None) or self._subagent_run_ids.pop(agent, None) or new_id()
            frame = _frame(SUBAGENT_FINISHED, subagentRunId=run_id)
            frame["name"] = agent  # 协议模型无 name 字段，作为额外属性（允许）——前端据此标注
            if payload.get("tool_use_id"):
                frame["toolCallId"] = str(payload["tool_use_id"])
            if payload.get("is_error"):
                frame["isError"] = True
            if payload.get("result") is not None:
                frame["result"] = payload["result"]
            return [frame]
        return [_custom("stage", payload)]

    def _on_unknown(self, semantic_type: str, payload: dict[str, Any]) -> list[dict]:
        return [_custom(semantic_type, payload)]
