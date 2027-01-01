"""chat SSE / stop 端点（spec §8）。

并发与预算纪律：
- 预算熔断（byok 跳过）→ 单项目锁 409 → 全局 Semaphore 忙碌帧
- turn 跑后台任务，与 SSE 连接解耦；订阅者断开不影响 agent
- SSE 头：Cache-Control: no-cache + X-Accel-Buffering: no（防隧道/反代攒缓冲）
"""

from __future__ import annotations

import asyncio
import contextlib
import json
from uuid import uuid4

from fastapi import APIRouter, HTTPException
from fastapi.responses import Response, StreamingResponse

from . import db, gateway, runs, title_gen
from .agent.runner import EventBus, run_turn
from .config import get_settings
from .db import get_conn
from .schemas import ChatRequest

router = APIRouter(prefix="/api/projects", tags=["chat"])

HEARTBEAT_SECONDS = 15.0

_SEMAPHORE: asyncio.Semaphore | None = None
_SSE_HEADERS = {"Cache-Control": "no-cache", "X-Accel-Buffering": "no"}


def _get_semaphore() -> asyncio.Semaphore:
    global _SEMAPHORE
    if _SEMAPHORE is None:
        _SEMAPHORE = asyncio.Semaphore(get_settings().semaphore)
    return _SEMAPHORE


def _sse_single(frame: dict) -> StreamingResponse:
    async def gen():
        yield f"data: {json.dumps(frame, ensure_ascii=False)}\n\n"

    return StreamingResponse(gen(), media_type="text/event-stream", headers=_SSE_HEADERS)


def _sse_from_bus(bus: EventBus, *, compact_replay: bool = False) -> StreamingResponse:
    async def stream():
        q = bus.subscribe(compact_replay=compact_replay)
        try:
            while True:
                try:
                    frame = await asyncio.wait_for(q.get(), timeout=HEARTBEAT_SECONDS)
                except asyncio.TimeoutError:
                    if bus.finished.is_set() and q.empty():
                        break
                    yield ": ping\n\n"
                    continue
                yield f"data: {json.dumps(frame, ensure_ascii=False)}\n\n"
                if frame.get("type") in ("RUN_FINISHED", "RUN_ERROR"):
                    break
        finally:
            bus.unsubscribe(q)

    return StreamingResponse(stream(), media_type="text/event-stream", headers=_SSE_HEADERS)


def _require_project(pid: str) -> None:
    conn = get_conn()
    try:
        if conn.execute("SELECT 1 FROM projects WHERE id=?", (pid,)).fetchone() is None:
            raise HTTPException(404, "项目不存在")
    finally:
        conn.close()


@router.post("/{pid}/chat")
async def chat(pid: str, req: ChatRequest):
    _require_project(pid)

    # ⓪ 网关预检：配错时即时给出明确提示（否则 CLI 要按退避重试约 3 分钟才报错）。
    # 同步 DNS/TCP 放线程里跑并限时——不得阻塞事件循环（评审 I6）。
    probe_base = req.byok.base_url if req.byok else None
    try:
        gw = await asyncio.wait_for(
            asyncio.to_thread(gateway.status, None, probe_base), timeout=4.0
        )
    except asyncio.TimeoutError:
        gw = {"configured": True, "reachable": False, "detail": "网关探测超时"}
    if not gw["reachable"]:
        return _sse_single(
            {
                "type": "RUN_ERROR",
                "message": f"模型网关不可达：{gw['detail']}",
                "code": "gateway_unreachable",
            }
        )

    # ① 日 token 预算熔断（BYOK 自带 key 不受服务额度限制）
    if not req.byok:
        if db.daily_tokens(db.today()) >= get_settings().daily_token_budget:
            return _sse_single(
                {
                    "type": "RUN_ERROR",
                    "message": "演示暂停：今日 token 预算已用完，明天自动恢复。"
                    "可在模型设置里填入自己的网关 Key 继续体验。",
                    "code": "daily_budget",
                }
            )

    # ② 单项目锁 + ③ 全局并发闸（原子占位：先同步登记 RUNS[pid] 再 await semaphore，
    # 防止并发双击穿透单项目锁检查并覆盖运行态）
    if pid in runs.RUNS:
        raise HTTPException(409, "该项目已有进行中的任务，请等待完成或先停止")

    semaphore = _get_semaphore()
    if semaphore.locked():
        return _sse_single(
            {"type": "RUN_ERROR", "message": "忙碌：并发已达上限，请稍后再试", "code": "busy"}
        )

    turn_id = uuid4().hex[:8]
    bus = EventBus()
    run_state = runs.RunState(project_id=pid, turn_id=turn_id, bus=bus)
    runs.RUNS[pid] = run_state
    acquired = False
    try:
        await semaphore.acquire()
        acquired = True

        # ④ user 消息行：请求时即落库（刷新也可见）
        conn = get_conn()
        try:
            cur = conn.execute(
                "INSERT INTO messages(project_id, role, content, created_at)"
                " VALUES (?, 'user', ?, ?)",
                (pid, req.message, db.now_iso()),
            )
            user_message_id = int(cur.lastrowid)
            conn.execute(
                "UPDATE projects SET updated_at=? WHERE id=?", (db.now_iso(), pid)
            )
            conn.commit()
        finally:
            conn.close()

        task = asyncio.create_task(
            run_turn(pid, turn_id, req, bus, user_message_id=user_message_id, semaphore=semaphore)
        )
        run_state.task = task
    except BaseException:
        if runs.RUNS.get(pid) is run_state:
            runs.RUNS.pop(pid, None)
        if acquired:
            semaphore.release()
        raise

    # ⑤ 若项目仍待 AI 命名，与主 Agent 并发异步提炼标题并推到本轮 SSE 流（同 pid 自动去重）
    if not req.bugfix:
        title_gen.schedule_auto_title(
            pid,
            message=req.message,
            mode=req.mode,
            model=req.model,
            byok=req.byok,
            bus=bus,
        )

    return _sse_from_bus(bus)


@router.get("/{pid}/run/stream")
async def stream_active_run(pid: str):
    """重连进行中的 turn：重放本轮已缓冲帧，并继续实时推送后续事件。

    若任务已结束（204），前端应立即拉取项目详情以展示已落库的最终记录。
    """
    _require_project(pid)
    state = runs.RUNS.get(pid)
    if state is None or state.bus is None:
        return Response(status_code=204)
    return _sse_from_bus(state.bus, compact_replay=True)


async def stop_run(pid: str) -> bool:
    """取消该项目进行中的 turn（按 cwd 精准终结，见 runner）。"""
    state = runs.RUNS.get(pid)
    if state is None:
        return False
    task = state.task
    if task is not None and not task.done():
        task.cancel()
    if state.bus is not None:
        with contextlib.suppress(asyncio.TimeoutError):
            await asyncio.wait_for(state.bus.finished.wait(), 15.0)
    runs.RUNS.pop(pid, None)
    return True


@router.post("/{pid}/stop")
async def stop(pid: str):
    if pid not in runs.RUNS:
        raise HTTPException(404, "无进行中的任务")
    ok = await stop_run(pid)
    return {"ok": ok}
