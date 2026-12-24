"""假 SDK 消息形状（test_stream / test_chat 共用，字段对齐 claude-agent-sdk 公开文档）。"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any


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
    is_error: bool = False
    api_error_status: int | None = None


@dataclass
class SystemMessage:
    subtype: str = "init"
    data: dict = field(default_factory=dict)


@dataclass
class HookEventMessage:
    pass


def make_fake_query(messages: list[Any], delay: float = 0.0):
    """构造可注入 runner.QUERY_FN 的假 query()。"""
    import asyncio

    async def fake_query(*, prompt: str, options: Any):
        for m in messages:
            if delay:
                await asyncio.sleep(delay)
            else:
                await asyncio.sleep(0)
            yield m

    return fake_query
