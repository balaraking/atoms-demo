"""运行注册表：项目 → 进行中的 turn。

Task 7 的 chat/stop 端点在这里登记与释放；本模块只提供状态查询，
GET /api/projects/{id} 的 run 字段从这里取。
"""

from __future__ import annotations

from dataclasses import dataclass


@dataclass
class RunState:
    project_id: str
    turn_id: str
    task: object | None = None  # asyncio.Task（chat 端点注入）
    bus: object | None = None  # EventBus（stop 等待完成用）


RUNS: dict[str, RunState] = {}


def run_status(pid: str) -> dict:
    state = RUNS.get(pid)
    if state is None:
        return {"active": False, "turn_id": None}
    return {"active": True, "turn_id": state.turn_id}
