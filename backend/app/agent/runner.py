"""后台 turn 任务：query() 消费链 → AG-UI 帧 → EventBus；落库/快照/日预算/取消。

关键设计（spec §7/§9/§16）：
- run 在后台 asyncio 任务中运行，与 SSE 连接解耦——浏览器断开不取消 agent
- 取消路径：有界 aclose + 仅按 cwd 匹配本项目 workspace 的 SIGKILL
  （Semaphore(2) 下两项目并发，绝不能按 cmdline 含 claude 全杀）
- 错误 ResultMessage 在编码前拦截：429/529/5xx 且尚未流出内容时重试一次
- 日 token 预算按 ResultMessage.usage 真实计数累计（USD 估算在网关模型下不可信）
- 凭证 redact：usage/事件里不带 env 值
"""

from __future__ import annotations

import asyncio
import json
import os
import signal
import subprocess
import sys
import time
from pathlib import Path
from typing import Any, Callable

from .. import db, runs, versions
from ..config import get_settings
from ..schemas import ChatRequest
from ..telemetry import get_metrics, log_event
from .agui import AguiEncoder
from .options import build_options, build_prompt
from .routing import (
    is_game_request,
    is_pixel_art_request,
    is_web_design_request,
    resolve_effective_mode,
    resolve_pixel_palette,
    resolve_slides_style,
)
from .stream import StreamAssembler

QUERY_FN: Any = None  # 测试注入点；None = 真实 claude_agent_sdk.query

_WRITE_TOOLS = frozenset({"Write", "Edit", "MultiEdit"})
_SUBAGENT_TOOLS = frozenset({"Agent", "Task"})
_RETRYABLE_STATUS = frozenset({429, 500, 502, 503, 529})
_CLOSE_TIMEOUT_SECONDS = 5.0
_MAX_HISTORY_TURNS = 10


def _real_query():
    from claude_agent_sdk import query

    return query


def _query_fn() -> Any:
    return QUERY_FN or _real_query()


class EventBus:
    """每 turn 一条：帧缓冲（落库/晚订阅重放）+ 订阅者队列 + 完成事件。"""

    def __init__(self) -> None:
        self.buffer: list[dict] = []
        self._subscribers: list[asyncio.Queue] = []
        self.finished = asyncio.Event()

    def subscribe(self, *, compact_replay: bool = False) -> asyncio.Queue:
        q: asyncio.Queue = asyncio.Queue()
        replay = compact_frames(self.buffer) if compact_replay else self.buffer
        for frame in replay:  # 晚订阅者重放全部历史
            q.put_nowait(frame)
        self._subscribers.append(q)
        return q

    def unsubscribe(self, q: asyncio.Queue) -> None:
        try:
            self._subscribers.remove(q)
        except ValueError:
            pass

    def publish(self, frame: dict) -> None:
        self.buffer.append(frame)
        for q in list(self._subscribers):
            q.put_nowait(frame)


def _publish_denials(emit: Callable[[dict], None]):
    """牢笼 on_deny → 即刻发 CUSTOM cage.denied（Terminal 红行留痕）。"""

    def on_deny(tool: str, path: str) -> None:
        emit(
            {"type": "CUSTOM", "name": "cage.denied", "value": {"tool": tool, "path": path}}
        )

    return on_deny


def _scrub_value(value: Any, replacements: list[tuple[str, str]]) -> Any:
    """递归替换字符串里的本机路径前缀（不动入参帧）。"""
    if isinstance(value, str):
        for old, new in replacements:
            if old in value:
                value = value.replace(old, new)
        return value
    if isinstance(value, list):
        return [_scrub_value(v, replacements) for v in value]
    if isinstance(value, dict):
        return {k: _scrub_value(v, replacements) for k, v in value.items()}
    return value


def make_emitter(bus: EventBus, prefixes: list[str]) -> Callable[[dict], None]:
    """run 的唯一出帧口：

    - 打原始时间戳（AG-UI 帧的 timestamp 字段）——回放时前端显示事件发生的时刻，
      而不是回放时刻；
    - 抹掉本机绝对路径：Terminal 对公网可见，`/Users/<用户名>/…` 既泄露目录
      结构与用户名，又冗长难读，统一替换成 `.`（相对形式）。最长前缀优先。
    """
    ordered = sorted({p for p in prefixes if p}, key=len, reverse=True)
    replacements = [(p, ".") for p in ordered]

    def emit(frame: dict) -> None:
        out = dict(frame)
        # AG-UI 协议：timestamp 为整数 epoch 毫秒
        out.setdefault("timestamp", int(time.time() * 1000))
        bus.publish(_scrub_value(out, replacements))

    return emit


_MERGEABLE_DELTAS = frozenset({"TEXT_MESSAGE_CONTENT", "REASONING_MESSAGE_CONTENT"})


def compact_frames(frames: list[dict]) -> list[dict]:
    """落库前合并同一条消息的连续文本/思维增量。

    线上流保持逐 token（实时打字机）；落库只存合并后的等价形——真实一轮曾
    落 34135 帧 / 3.87MB，其中 97% 是逐 token 思维增量。只合并紧邻且
    messageId 相同的增量，顺序与其余帧原样保留；不改入参（线上订阅者仍持有原帧）。
    """
    out: list[dict] = []
    for frame in frames:
        if frame.get("type") in _MERGEABLE_DELTAS and out:
            prev = out[-1]
            if (
                prev.get("type") == frame.get("type")
                and prev.get("messageId") == frame.get("messageId")
                and isinstance(frame.get("delta"), str)
            ):
                prev["delta"] = str(prev.get("delta", "")) + frame["delta"]
                continue
        out.append(dict(frame))
    return out


def _history(pid: str, before_id: int | None) -> list[dict]:
    conn = db.get_conn()
    try:
        if before_id is not None:
            rows = conn.execute(
                "SELECT role, content FROM messages WHERE project_id=? AND id<?"
                " ORDER BY id DESC LIMIT ?",
                (pid, before_id, _MAX_HISTORY_TURNS),
            ).fetchall()
        else:
            rows = conn.execute(
                "SELECT role, content FROM messages WHERE project_id=?"
                " ORDER BY id DESC LIMIT ?",
                (pid, _MAX_HISTORY_TURNS),
            ).fetchall()
    finally:
        conn.close()
    return [{"role": r["role"], "content": r["content"]} for r in reversed(rows)]


def _to_dict(value: Any) -> dict:
    if isinstance(value, dict):
        return value
    if value is None:
        return {}
    try:
        d = json.loads(json.dumps(value, default=str))
        return d if isinstance(d, dict) else {}
    except (TypeError, ValueError):
        return {}


def _summarize_task(tool_input: dict) -> str:
    raw = tool_input.get("description") or tool_input.get("prompt") or ""
    if not isinstance(raw, str):
        return ""
    first_line = next((ln.strip() for ln in raw.splitlines() if ln.strip()), "")
    return first_line[:140]


def _extra_semantics(
    etype: str,
    payload: dict,
    agent_tools: dict[str, str],
    write_tools: dict[str, str] | None = None,
    list_files: Callable[[], list[str]] | None = None,
    last_files: list[str] | None = None,
    lead_agent: str = "mike",
    subagent_spoke: set[str] | None = None,
):
    """主语义事件之外派生的事件（files.changed / stage / 兜底子代理答复）。"""
    if etype == "tool.started":
        name = payload.get("tool_name")
        tool_input = payload.get("tool_input") or {}
        tid = str(payload.get("tool_use_id") or "")
        if name in _WRITE_TOOLS:
            fp = tool_input.get("file_path") or tool_input.get("path")
            if isinstance(fp, str) and fp:
                if write_tools is not None and tid:
                    write_tools[tid] = fp
                yield ("files.changed", {"changed": [fp]})
        if name in _SUBAGENT_TOOLS:
            subagent = tool_input.get("subagent_type")
            if subagent:
                sub = str(subagent)
                agent_tools[tid] = sub
                stage_payload: dict[str, Any] = {
                    "agent": sub,
                    "stage": "start",
                    "from_agent": str(payload.get("agent") or lead_agent),
                }
                if tid:
                    stage_payload["tool_use_id"] = tid
                task_summary = _summarize_task(tool_input) if isinstance(tool_input, dict) else ""
                if task_summary:
                    stage_payload["task"] = task_summary
                yield ("stage", stage_payload)
    elif etype == "tool.completed":
        tid = str(payload.get("tool_use_id") or "")
        is_subagent = tid in agent_tools
        if is_subagent:
            sub = agent_tools[tid]
            # 若子代理仅通过 ToolResult 返回最终报告而未流式/中途发出 AssistantMessage，
            # 补发一条归属该角色的对话消息，让团队协作界面像真人接力对话一样完整可见。
            raw_content = str(payload.get("content") or "").strip()
            spoke = subagent_spoke is not None and (tid in subagent_spoke or sub in subagent_spoke)
            if raw_content and not spoke and not payload.get("is_error"):
                yield ("agent.message", {"role": "assistant", "agent": sub, "text": raw_content})
            done_payload: dict[str, Any] = {"agent": sub, "stage": "done"}
            if tid:
                done_payload["tool_use_id"] = tid
            if payload.get("is_error"):
                done_payload["is_error"] = True
            yield ("stage", done_payload)
        if list_files is not None and last_files is not None and not payload.get("is_error"):
            written_fp = write_tools.pop(tid, None) if write_tools is not None else None
            if written_fp is not None or is_subagent:
                current_files = list_files()
                added_or_changed = [f for f in current_files if f not in last_files]
                changed = [written_fp] if written_fp else added_or_changed
                if written_fp or current_files != last_files:
                    last_files[:] = current_files
                    yield ("files.changed", {"changed": changed or current_files, "files": current_files})


async def run_turn(
    project_id: str,
    turn_id: str,
    req: ChatRequest,
    bus: EventBus,
    *,
    user_message_id: int | None = None,
    query_fn: Any = None,
    semaphore: asyncio.Semaphore | None = None,
) -> None:
    started = time.monotonic()
    q_fn = query_fn or _query_fn()
    settings = get_settings()
    ws = settings.workspace_of(project_id)
    scrub_pairs = [(str(ws), "."), (str(settings.data_dir), ".")]
    model_note = req.model or (req.byok.model if req.byok else None)
    # 唯一出帧口：打原始时间戳 + 抹掉本机绝对路径（workspace 前缀最长，优先）
    emit = make_emitter(bus, [str(ws), str(settings.data_dir)])

    final_text = ""
    usage: dict = {}
    cost: float | None = None
    canceled = False
    error: dict | None = None
    agen: Any = None
    first_action_ms: int | None = None

    from ..files import list_workspace_files

    def _snapshot_files() -> list[str]:
        return list_workspace_files(ws) if ws.is_dir() else []

    async def _consume_once(
        prompt: str, options: Any, initial_files: list[str], lead_agent: str
    ) -> dict | None:
        """消费一轮 query()。返回错误 dict（已编码前拦截）或 None（成功/未出错）。"""
        nonlocal agen, final_text, usage, cost, first_action_ms
        agent_tools: dict[str, str] = {}
        write_tools: dict[str, str] = {}
        subagent_spoke: set[str] = set()
        tracked_files = list(initial_files)
        assembler = StreamAssembler()
        encoder = AguiEncoder(thread_id=project_id, run_id=turn_id)
        agen = q_fn(prompt=prompt, options=options)
        async for message in agen:
            cls = type(message).__name__
            if cls == "ResultMessage" and getattr(message, "is_error", False):
                # 错误结果同样消耗了 token：先记账再返回（评审 I7）
                usage = _to_dict(getattr(message, "usage", None))
                cost = getattr(message, "total_cost_usd", None)
                return {
                    "message": str(getattr(message, "result", "") or "执行失败"),
                    "status": getattr(message, "api_error_status", None),
                }
            parent_tid = str(getattr(message, "parent_tool_use_id", None) or "")
            for etype, payload in assembler.process(message):
                if etype in ("agent.message", "agent.text.delta") and payload.get("agent"):
                    text_body = str(payload.get("text") or payload.get("delta") or "").strip()
                    if text_body:
                        subagent_spoke.add(str(payload["agent"]))
                        if parent_tid:
                            subagent_spoke.add(parent_tid)
                for frame in encoder.encode(etype, payload):
                    if first_action_ms is None and frame.get("type") in (
                        "TOOL_CALL_START",
                        "TEXT_MESSAGE_CONTENT",
                    ):
                        first_action_ms = int((time.monotonic() - started) * 1000)
                    emit(frame)
                for extra_type, extra_payload in _extra_semantics(
                    etype,
                    payload,
                    agent_tools,
                    write_tools=write_tools,
                    list_files=_snapshot_files,
                    last_files=tracked_files,
                    lead_agent=lead_agent,
                    subagent_spoke=subagent_spoke,
                ):
                    for frame in encoder.encode(extra_type, extra_payload):
                        emit(frame)
            if cls == "ResultMessage":
                final_text = str(getattr(message, "result", "") or "")
                usage = _to_dict(getattr(message, "usage", None))
                cost = getattr(message, "total_cost_usd", None)
        return None

    try:
        # —— 准备阶段同样在 try 内：任何一步失败都要走统一收尾（评审 I2）——
        effective_mode, escalated, escalate_reason = resolve_effective_mode(
            req.mode, req.message, bugfix=req.bugfix
        )
        lead_agent = "mike" if effective_mode == "team" else "alex"

        conn = db.get_conn()
        try:
            row = conn.execute("SELECT name FROM projects WHERE id=?", (project_id,)).fetchone()
            name = row["name"] if row else project_id
            conn.execute(
                "UPDATE projects SET mode=?, model=?, updated_at=? WHERE id=?",
                (effective_mode, model_note, db.now_iso(), project_id),
            )
            conn.commit()
        finally:
            conn.close()

        files = list_workspace_files(ws) if ws.is_dir() else []
        history = _history(project_id, user_message_id)
        prompt = build_prompt(
            project_name=name,
            files=files,
            history=history,
            message=req.message,
            bugfix=req.bugfix,
            error_context=req.error_context,
        )
        byok_dict = req.byok.model_dump() if req.byok else None
        game_skills = effective_mode != "slides" and is_game_request(
            req.message, project_name=name, files=files
        )
        pixel_skills = game_skills and is_pixel_art_request(
            req.message, project_name=name, files=files
        )
        pixel_palette = (
            resolve_pixel_palette(req.message, project_name=name) if pixel_skills else None
        )
        web_design_skills = (
            effective_mode != "slides"
            and not req.bugfix
            and is_web_design_request(
                req.message, project_name=name, files=files, is_game=game_skills
            )
        )
        slides_skills = effective_mode == "slides" and not req.bugfix
        slides_style = (
            resolve_slides_style(req.message, project_name=name) if slides_skills else None
        )
        options = build_options(
            effective_mode,
            req.model,
            byok_dict,
            ws,
            project_id=project_id,
            on_deny=_publish_denials(emit),
            game_skills=game_skills,
            pixel_skills=pixel_skills,
            pixel_palette=pixel_palette,
            web_design_skills=web_design_skills,
            slides_skills=slides_skills,
            slides_style=slides_style,
        )

        run_started_frame: dict[str, Any] = {
            "type": "RUN_STARTED",
            "threadId": project_id,
            "runId": turn_id,
            "mode": effective_mode,
            "model": model_note or "",
        }
        if game_skills:
            run_started_frame["gameSkills"] = True
            if pixel_palette:
                run_started_frame["pixelPalette"] = pixel_palette
        if web_design_skills:
            run_started_frame["webDesignSkills"] = True
        if slides_skills:
            run_started_frame["slidesSkills"] = True
            if slides_style:
                run_started_frame["slidesStyle"] = slides_style
        if escalated:
            run_started_frame["escalatedFrom"] = req.mode
            run_started_frame["escalateReason"] = escalate_reason
        emit(run_started_frame)

        if escalated:
            emit(
                {
                    "type": "CUSTOM",
                    "name": "mode.escalated",
                    "value": {
                        "from": req.mode,
                        "to": effective_mode,
                        "reason": escalate_reason,
                    },
                }
            )

        pre_stream_frames = len(bus.buffer)
        for attempt in (1, 2):
            error = await _consume_once(prompt, options, files, lead_agent)
            if error is None:
                break
            retryable = (
                error.get("status") in _RETRYABLE_STATUS
                and attempt == 1
                and len(bus.buffer) <= pre_stream_frames  # 尚未流出任何内容，重试不重复事件
            )
            if retryable:
                await _bounded_aclose(agen)
                agen = None
                continue
            break
    except asyncio.CancelledError:
        canceled = True
        await _bounded_aclose(agen)
        _kill_claude_children_for(ws)
        raise
    except Exception as exc:  # noqa: BLE001 — 任何意外都必须是 RUN_ERROR，不能当成功（评审 I1）
        if error is None:
            error = {"message": f"{type(exc).__name__}: {exc}", "status": None}
    finally:
        # finally 里禁止 await（取消路径重入）——全部同步操作；
        # 每一步各自兜底，任何一步失败都不得跳过下面的清理（评审 I2）
        try:
            duration_ms = int((time.monotonic() - started) * 1000)
            version_seq: int | None = None
            if not canceled and error is None:
                try:
                    version_seq = versions.snapshot(
                        project_id,
                        "bugfix" if req.bugfix else "generate",
                        _scrub_value(final_text or "完成", scrub_pairs)[:120],
                    )
                except Exception as exc:  # noqa: BLE001
                    sys.stderr.write(f"[runner] 快照失败: {exc!r}\n")

            if error is not None:
                terminal = {
                    "type": "RUN_ERROR",
                    "message": error.get("message") or "执行失败",
                    "code": str(error.get("status") or ""),
                }
            elif canceled:
                terminal = {"type": "RUN_ERROR", "message": "任务已被用户取消", "code": "canceled"}
            else:
                terminal = {
                    "type": "RUN_FINISHED",
                    "threadId": project_id,
                    "runId": turn_id,
                    "result": {
                        "summary": final_text[:200],
                        "version_seq": version_seq,
                        "duration_ms": duration_ms,
                        "usage": usage,
                        "cost_usd": cost,
                    },
                }
            emit(terminal)

            # assistant 行（events_json 含终止帧——回放完整）
            try:
                conn = db.get_conn()
                try:
                    conn.execute(
                        "INSERT INTO messages(project_id, role, content, events_json, cost_usd,"
                        " duration_ms, usage_json, model, created_at)"
                        " VALUES (?,?,?,?,?,?,?,?,?)",
                        (
                            project_id,
                            "assistant",
                            _scrub_value(final_text, scrub_pairs)
                            or ("（已取消）" if canceled else ""),
                            json.dumps(compact_frames(bus.buffer), ensure_ascii=False),
                            cost,
                            duration_ms,
                            json.dumps(usage, ensure_ascii=False) if usage else None,
                            model_note,
                            db.now_iso(),
                        ),
                    )
                    conn.commit()
                finally:
                    conn.close()
            except Exception as exc:  # noqa: BLE001
                sys.stderr.write(f"[runner] 落库失败: {exc!r}\n")

            # 日 token 预算：真实计数；BYOK 不消耗额度
            try:
                tokens = db.tokens_of(usage)
                if not req.byok and tokens > 0:
                    db.add_daily_tokens(db.today(), tokens)
            except Exception as exc:  # noqa: BLE001
                sys.stderr.write(f"[runner] 预算记账失败: {exc!r}\n")

            # 轻量指标与结构化运行日志（记录首步产出耗时与结果，便于观测思考阻塞）
            try:
                outcome = "failed" if error is not None else ("canceled" if canceled else "succeeded")
                get_metrics().record_agent_run(
                    outcome=outcome,
                    duration_ms=duration_ms,
                    first_action_ms=first_action_ms,
                )
                log_event(
                    "agent.run_finished",
                    level="warning" if outcome == "failed" else "info",
                    project_id=project_id,
                    turn_id=turn_id,
                    mode=req.mode,
                    outcome=outcome,
                    duration_ms=duration_ms,
                    first_action_ms=first_action_ms,
                )
            except Exception:
                pass
        finally:
            bus.finished.set()
            runs.RUNS.pop(project_id, None)
            if semaphore is not None:
                semaphore.release()


async def _bounded_aclose(agen: Any, timeout: float = _CLOSE_TIMEOUT_SECONDS) -> None:
    """有界关闭 query() 异步生成器（SDK ≥0.2.111 已屏蔽取消并清理子进程）。"""
    if agen is None or not hasattr(agen, "aclose"):
        return
    closer = asyncio.ensure_future(agen.aclose())
    done, _ = await asyncio.wait({closer}, timeout=timeout)
    if not done:
        closer.cancel()  # 放弃等待；子进程交由 _kill_claude_children_for 兜底


def _child_cwds() -> list[tuple[int, Path | None]]:
    """本进程直接子进程及其 cwd（尽力而为，跨平台）。"""
    out: list[tuple[int, Path | None]] = []
    proc = Path("/proc")
    if proc.is_dir():  # Linux（Docker）
        for entry in os.listdir("/proc"):
            if not entry.isdigit():
                continue
            pid = int(entry)
            try:
                status = (proc / entry / "status").read_text(
                    encoding="utf-8", errors="replace"
                )
                ppid = next(
                    int(line.split(":", 1)[1])
                    for line in status.splitlines()
                    if line.startswith("PPid:")
                )
                if ppid != os.getpid():
                    continue
                cwd = os.readlink(f"/proc/{pid}/cwd")
            except (OSError, StopIteration, ValueError):
                continue
            out.append((pid, Path(cwd) if cwd else None))
        return out
    # macOS：pgrep 枚举直接子进程，lsof 解析各自 cwd
    try:
        pids = subprocess.run(
            ["pgrep", "-P", str(os.getpid())],
            capture_output=True, text=True, timeout=5,
        ).stdout.split()
    except (OSError, subprocess.SubprocessError):
        return out
    for raw in pids:
        try:
            pid = int(raw)
        except ValueError:
            continue
        cwd = None
        try:
            r = subprocess.run(
                ["lsof", "-a", "-p", str(pid), "-d", "cwd", "-Fn"],
                capture_output=True, text=True, timeout=5,
            )
            for line in r.stdout.splitlines():
                if line.startswith("n"):
                    cwd = line[1:]
                    break
        except (OSError, subprocess.SubprocessError):
            pass
        out.append((pid, Path(cwd) if cwd else None))
    return out


def _kill_claude_children_for(ws: Path) -> list[int]:
    """SIGKILL 仅限 cwd 落在本项目 workspace 的直接子进程。

    绝不按 cmdline 含 claude 全杀：Semaphore(2) 下并发项目会误杀邻居。
    """
    killed: list[int] = []
    ws_resolved = ws.resolve()
    for pid, cwd in _child_cwds():
        if cwd is None:
            continue
        try:
            if Path(cwd).resolve().is_relative_to(ws_resolved):
                os.kill(pid, signal.SIGKILL)
                killed.append(pid)
        except (ProcessLookupError, PermissionError, OSError):
            continue
    return killed
