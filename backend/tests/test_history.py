"""历史回放帧裁剪：详情接口每次刷新都要下发全部历史，不能把工具读写的整份文件带上。"""

from __future__ import annotations

import json

from app.history import TOOL_RESULT_MAX_CHARS, compact_events


def compact(raw: list[dict]) -> list[dict]:
    return json.loads(compact_events(json.dumps(raw, ensure_ascii=False)))


def test_write_args_keep_only_the_short_fields():
    """Write 的入参里是整份源码；时间线只按 file_path 一行展示。"""
    out = compact(
        [
            {"type": "TOOL_CALL_START", "toolCallId": "t1", "toolCallName": "Write"},
            {
                "type": "TOOL_CALL_ARGS",
                "toolCallId": "t1",
                "delta": json.dumps({"file_path": "/data/workspaces/p/index.html", "content": "x" * 50000}),
            },
        ]
    )
    assert out[0] == {"type": "TOOL_CALL_START", "toolCallId": "t1", "toolCallName": "Write"}
    assert json.loads(out[1]["delta"]) == {"file_path": "/data/workspaces/p/index.html"}


def test_tool_args_keep_short_fallback_fields_in_order():
    """没有首选字段时前端取"第一个短字符串字段"——短字段必须原样、按原顺序保留。"""
    out = compact(
        [
            {
                "type": "TOOL_CALL_ARGS",
                "toolCallId": "t1",
                "delta": json.dumps({"n": 3, "flag": True, "empty": "  ", "long": "y" * 200, "later": "src/"}),
            }
        ]
    )
    assert json.loads(out[0]["delta"]) == {"later": "src/"}


def test_handoff_args_keep_subagent_and_task_summary():
    """Agent / Task 的 description、prompt 是委派摘要的来源，长 prompt 只留开头。"""
    out = compact(
        [
            {
                "type": "TOOL_CALL_ARGS",
                "toolCallId": "t2",
                "delta": json.dumps(
                    {
                        "description": "重构精灵绘制",
                        "prompt": "请先读取 sprites.js，然后……" + "细" * 4000,
                        "subagent_type": "alex",
                    }
                ),
            }
        ]
    )
    delta = json.loads(out[0]["delta"])
    assert delta["description"] == "重构精灵绘制"
    assert delta["subagent_type"] == "alex"
    assert len(delta["prompt"]) < 500 and delta["prompt"].startswith("请先读取 sprites.js")


def test_tool_result_is_cut_to_what_the_ui_shows():
    """Read 的返回是整份文件；前端最多展示前 200 个字符。"""
    out = compact([{"type": "TOOL_CALL_RESULT", "toolCallId": "t1", "content": "z" * 90000}])
    assert out[0]["content"] == "z" * TOOL_RESULT_MAX_CHARS
    assert TOOL_RESULT_MAX_CHARS >= 200


def test_short_tool_result_is_untouched():
    out = compact([{"type": "TOOL_CALL_RESULT", "toolCallId": "t1", "content": "File created successfully"}])
    assert out[0]["content"] == "File created successfully"


def test_subagent_result_and_custom_payloads_are_capped():
    out = compact(
        [
            {"type": "SUBAGENT_FINISHED", "subagentRunId": "s1", "name": "alex", "result": "r" * 90000},
            {"type": "CUSTOM", "name": "agent.result", "value": {"agent": "alex", "result": "q" * 90000}},
        ]
    )
    assert len(out[0]["result"]) == TOOL_RESULT_MAX_CHARS
    assert len(out[1]["value"]["result"]) < 90000


def test_frames_the_chat_renders_are_untouched():
    """正文、思考、文件变更与运行统计都是界面要渲染的内容，必须逐字节保留。"""
    frames = [
        {"type": "RUN_STARTED", "threadId": "p", "runId": "r1", "mode": "team", "timestamp": 1},
        {"type": "REASONING_MESSAGE_CONTENT", "messageId": "m1", "delta": "想" * 3000},
        {"type": "TEXT_MESSAGE_CONTENT", "messageId": "m2", "delta": "完成" * 3000},
        {
            "type": "CUSTOM",
            "name": "files.changed",
            "value": {"changed": ["index.html"], "files": ["index.html", "src/main.js"]},
        },
        {"type": "CUSTOM", "name": "cage.denied", "value": {"tool": "Read", "path": "/etc/passwd"}},
        {"type": "RUN_FINISHED", "threadId": "p", "runId": "r1", "result": {"duration_ms": 12, "version_seq": 4}},
        {"type": "RUN_ERROR", "message": "任务已被用户取消", "code": "canceled"},
    ]
    assert compact(frames) == frames


def test_unparseable_events_are_returned_as_is():
    assert compact_events("not json") == "not json"
    assert compact_events("") == ""
    assert compact_events(None) is None
