"""历史回放帧裁剪：项目详情接口下发 events_json 之前，去掉界面渲染不出来的大段文本。

详情接口每次刷新都要下发一个项目的全部历史。一轮构建里 Write 的入参是整份源码、
Read 的返回是整份文件，而对话时间线对每次工具调用只显示"工具名 + 目标路径"一行；
不裁剪的话，对话越多刷新越慢（实测 11 条消息的详情响应 1.6 MB，其中八成是这类内容）。

只裁剪明确不会被界面使用的字段，正文 / 思考 / 文件变更等原样保留；数据库里的
原始事件不动，需要完整审计时仍可从库里取。
"""

from __future__ import annotations

import json
from typing import Any

# 前端 stores/agui.ts 的 extractToolDetail 只认"非空且长度小于 200 的字符串字段"，
# 据此决定终端行与时间线里显示的目标路径；更长的字段不会被选中，可以不带。
_TOOL_INPUT_FIELD_MAX = 200
# Agent / Task 的 description、prompt 是委派摘要（handoffTask）的来源，前端只取前 120 个字符
_HANDOFF_KEYS = frozenset({"description", "prompt"})
_HANDOFF_TEXT_MAX = 300
# 前端对工具结果最多展示前 200 个字符（失败原因）
TOOL_RESULT_MAX_CHARS = 400
_CUSTOM_TEXT_MAX = 2000


def _compact_tool_input(raw: Any) -> Any:
    if not isinstance(raw, str) or not raw.strip():
        return raw
    try:
        parsed = json.loads(raw)
    except ValueError:
        return raw
    if not isinstance(parsed, dict):
        return raw
    kept: dict[str, Any] = {}
    for key, value in parsed.items():
        if not isinstance(value, str) or not value.strip():
            continue
        if key in _HANDOFF_KEYS:
            kept[key] = value[:_HANDOFF_TEXT_MAX]
        elif len(value) < _TOOL_INPUT_FIELD_MAX:
            kept[key] = value
    return json.dumps(kept, ensure_ascii=False)


def _cut(value: Any, limit: int) -> Any:
    return value[:limit] if isinstance(value, str) and len(value) > limit else value


def _cut_deep(value: Any) -> Any:
    """CUSTOM 事件的 value 结构随事件名而异：只截断超长字符串，不改结构。"""
    if isinstance(value, str):
        return _cut(value, _CUSTOM_TEXT_MAX)
    if isinstance(value, dict):
        return {key: _cut_deep(item) for key, item in value.items()}
    if isinstance(value, list):
        return [_cut_deep(item) for item in value]
    return value


def _compact_frame(frame: Any) -> Any:
    if not isinstance(frame, dict):
        return frame
    kind = frame.get("type")
    if kind == "TOOL_CALL_ARGS":
        return {**frame, "delta": _compact_tool_input(frame.get("delta"))}
    if kind == "TOOL_CALL_RESULT":
        return {**frame, "content": _cut(frame.get("content"), TOOL_RESULT_MAX_CHARS)}
    if kind == "SUBAGENT_FINISHED":
        return {**frame, "result": _cut(frame.get("result"), TOOL_RESULT_MAX_CHARS)}
    if kind == "CUSTOM":
        return {**frame, "value": _cut_deep(frame.get("value"))}
    return frame


def compact_events(events_json: str | None) -> str | None:
    """把一条 assistant 消息的 events_json 裁剪成界面回放所需的字段。

    解析失败的 events_json（旧数据 / 损坏数据）原样返回：裁剪不能让历史凭空消失。
    """
    if not events_json:
        return events_json
    try:
        frames = json.loads(events_json)
    except ValueError:
        return events_json
    if not isinstance(frames, list):
        return events_json
    return json.dumps([_compact_frame(frame) for frame in frames], ensure_ascii=False)
