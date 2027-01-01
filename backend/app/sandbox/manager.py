"""沙箱生命周期管理器：按需启动、日志环形缓冲 + SSE 推送、命令执行、空闲自动回收。"""

from __future__ import annotations

import asyncio
import time
import uuid
from collections import deque
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Literal

from ..config import Settings, get_settings
from ..telemetry import get_metrics, log_event
from .drivers import (
    DockerSiblingDriver,
    DriverName,
    ExecOutcome,
    RunningHandle,
    SandboxDriver,
    SubprocessSandboxDriver,
    wait_port_ready,
)
from .policy import detect_runtime_spec

SandboxStatusName = Literal["stopped", "starting", "running", "stopping", "error"]
LogStreamName = Literal["stdout", "stderr", "system"]
LogSourceName = Literal["lifecycle", "preview", "exec", "agent"]

_MAX_LOG_LINES = 1000


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


@dataclass
class SandboxLogEntry:
    seq: int
    timestamp: str
    stream: LogStreamName
    source: LogSourceName
    text: str

    def to_dict(self) -> dict[str, Any]:
        return {
            "seq": self.seq,
            "timestamp": self.timestamp,
            "stream": self.stream,
            "source": self.source,
            "text": self.text,
        }


@dataclass
class ProjectSandboxState:
    project_id: str
    driver: DriverName = "subprocess"
    status: SandboxStatusName = "stopped"
    handle: RunningHandle | None = None
    runtime_kind: str = "static"
    start_command: str | None = None
    preview_ready: bool = False
    started_at: str | None = None
    started_mono: float | None = None
    last_active_at: str | None = None
    last_active_mono: float | None = None
    error_message: str | None = None
    active_execs: int = 0
    logs: deque[SandboxLogEntry] = field(default_factory=lambda: deque(maxlen=_MAX_LOG_LINES))
    next_seq: int = 1
    subscribers: list[asyncio.Queue] = field(default_factory=list)
    lock: asyncio.Lock = field(default_factory=asyncio.Lock)


class SandboxManager:
    """管理全部项目的沙箱实例、日志流与空闲超时回收。"""

    def __init__(
        self,
        *,
        settings: Settings | None = None,
        docker_driver: SandboxDriver | None = None,
        subprocess_driver: SandboxDriver | None = None,
    ) -> None:
        self._settings = settings
        self._docker_driver = docker_driver
        self._subprocess_driver = subprocess_driver
        self._states: dict[str, ProjectSandboxState] = {}
        self._reaper_task: asyncio.Task | None = None

    @property
    def settings(self) -> Settings:
        return self._settings or get_settings()

    def _get_docker_driver(self) -> SandboxDriver:
        if self._docker_driver is None:
            s = self.settings
            self._docker_driver = DockerSiblingDriver(
                docker_host=s.sandbox_docker_host,
                image=s.sandbox_image,
                network=s.sandbox_network,
                data_volume=s.sandbox_data_volume,
                volume_subpath=s.sandbox_volume_subpath,
                host_data_dir=s.sandbox_host_data_dir,
                data_dir=s.data_dir,
                memory_mb=s.sandbox_memory_mb,
                cpus=s.sandbox_cpus,
                pids_limit=s.sandbox_pids_limit,
            )
        return self._docker_driver

    def _get_subprocess_driver(self) -> SandboxDriver:
        if self._subprocess_driver is None:
            self._subprocess_driver = SubprocessSandboxDriver(data_dir=self.settings.data_dir)
        return self._subprocess_driver

    def _driver_for_handle(self, handle: RunningHandle) -> SandboxDriver:
        return self._get_docker_driver() if handle.driver == "docker" else self._get_subprocess_driver()

    def active_count(self) -> int:
        return sum(1 for s in self._states.values() if s.status in ("starting", "running"))

    async def cleanup_orphans(self) -> list[str]:
        """启动阶段清理主服务重启前遗留的 Docker 孤儿沙箱容器。"""
        mode = (self.settings.sandbox_mode or "auto").strip().lower()
        if mode == "subprocess":
            return []
        docker_drv = self._get_docker_driver()
        if not hasattr(docker_drv, "cleanup_orphans"):
            return []
        if not await docker_drv.is_available():
            return []
        cleaned = await docker_drv.cleanup_orphans()  # type: ignore[attr-defined]
        if cleaned:
            get_metrics().record_sandbox_orphans_cleaned(len(cleaned))
            log_event("sandbox.orphans_cleaned", count=len(cleaned), containers=cleaned)
        return cleaned

    async def resolve_driver(self) -> tuple[SandboxDriver, bool]:
        """按配置模式探测驱动：auto 优先 Docker，不可用则自动降级 subprocess。"""
        mode = (self.settings.sandbox_mode or "auto").strip().lower()
        docker_drv = self._get_docker_driver()
        docker_ok = await docker_drv.is_available()
        if mode == "docker":
            if not docker_ok:
                raise RuntimeError("已强制配置 Docker 沙箱模式，但 Docker 引擎或 Socket Proxy 不可达")
            return docker_drv, True
        if mode == "subprocess":
            return self._get_subprocess_driver(), docker_ok
        if docker_ok:
            return docker_drv, True
        return self._get_subprocess_driver(), False

    def _state_of(self, project_id: str) -> ProjectSandboxState:
        state = self._states.get(project_id)
        if state is None:
            state = ProjectSandboxState(project_id=project_id)
            self._states[project_id] = state
        return state

    def _append_log(
        self,
        state: ProjectSandboxState,
        *,
        stream: LogStreamName,
        source: LogSourceName,
        text: str,
    ) -> SandboxLogEntry:
        entry = SandboxLogEntry(
            seq=state.next_seq,
            timestamp=_now_iso(),
            stream=stream,
            source=source,
            text=text,
        )
        state.next_seq += 1
        state.logs.append(entry)
        self._publish(state, "log", entry.to_dict())
        return entry

    def _publish(self, state: ProjectSandboxState, event: str, data: dict[str, Any]) -> None:
        payload = {"event": event, "data": data}
        for q in list(state.subscribers):
            try:
                q.put_nowait(payload)
            except asyncio.QueueFull:
                pass

    def _touch(self, state: ProjectSandboxState) -> None:
        now_m = asyncio.get_running_loop().time()
        state.last_active_mono = now_m
        state.last_active_at = _now_iso()

    def touch(self, project_id: str) -> None:
        state = self._states.get(project_id)
        if state is not None and state.status == "running":
            try:
                self._touch(state)
            except RuntimeError:
                state.last_active_at = _now_iso()

    async def status_dict(self, project_id: str, workspace: Path) -> dict[str, Any]:
        state = self._state_of(project_id)
        driver, docker_ok = await self.resolve_driver()
        spec = detect_runtime_spec(workspace)
        idle_timeout = self.settings.sandbox_idle_timeout_sec
        idle_remaining: int | None = None
        if state.status == "running" and state.last_active_mono is not None:
            elapsed = max(0.0, asyncio.get_running_loop().time() - state.last_active_mono)
            idle_remaining = max(0, int(idle_timeout - elapsed))

        running_port = state.handle.proxy_port if state.handle else None
        return {
            "project_id": project_id,
            "driver": state.driver if state.status != "stopped" else driver.name,
            "available_driver": driver.name,
            "docker_available": docker_ok,
            "status": state.status,
            "container_id": state.handle.container_id if state.handle else None,
            "pid": state.handle.pid if state.handle else None,
            "runtime_kind": state.runtime_kind if state.status != "stopped" else spec.kind,
            "start_command": state.start_command if state.status != "stopped" else spec.start_command,
            "preview_port": running_port,
            "preview_ready": state.preview_ready and state.status == "running",
            "preview_url": f"/sandbox-preview/{project_id}/" if (state.preview_ready and state.status == "running") else None,
            "started_at": state.started_at,
            "last_active_at": state.last_active_at,
            "idle_timeout_sec": idle_timeout,
            "idle_remaining_sec": idle_remaining,
            "error_message": state.error_message,
            "quick_commands": [{"label": q.label, "command": q.command} for q in spec.quick_commands],
        }

    def get_proxy_target(self, project_id: str) -> tuple[str, int] | None:
        state = self._states.get(project_id)
        if state is None or state.status != "running" or state.handle is None:
            return None
        return state.handle.proxy_host, state.handle.proxy_port

    async def _evict_lru_if_needed(self, exclude_project_id: str) -> list[str]:
        """超出最大并发运行沙箱数时，按最近活跃时间淘汰最久未活跃且无执行中命令的沙箱。"""
        limit = max(1, int(self.settings.sandbox_max_concurrent))
        evicted: list[str] = []
        while True:
            active_others = [
                (pid, st)
                for pid, st in list(self._states.items())
                if pid != exclude_project_id and st.status in ("starting", "running")
            ]
            if len(active_others) < limit:
                break
            candidates = [
                (pid, st)
                for pid, st in active_others
                if st.status == "running" and st.active_execs == 0
            ]
            if not candidates:
                break
            candidates.sort(key=lambda item: item[1].last_active_mono or 0.0)
            victim_pid, _ = candidates[0]
            ws = self.settings.workspace_of(victim_pid)
            await self.stop(
                victim_pid,
                ws,
                reason=f"超出最大并发沙箱上限（{limit}），LRU 自动休眠",
            )
            evicted.append(victim_pid)
            get_metrics().record_sandbox_lru_eviction()
            log_event("sandbox.lru_evicted", victim_project_id=victim_pid, trigger_project_id=exclude_project_id, limit=limit)
        return evicted

    async def _start_locked(
        self,
        state: ProjectSandboxState,
        project_id: str,
        workspace: Path,
        *,
        command_override: str | None = None,
        force_restart: bool = False,
    ) -> dict[str, Any]:
        if state.status == "running" and state.handle is not None and not force_restart:
            drv = self._driver_for_handle(state.handle)
            alive = await drv.is_handle_alive(state.handle)
            if alive:
                self._touch(state)
                return await self.status_dict(project_id, workspace)
            # 检测到容器或子进程已意外退出，清理状态后自动拉起新实例
            get_metrics().record_sandbox_crash()
            log_event("sandbox.crash_detected", project_id=project_id, driver=state.handle.driver, phase="reuse")
            self._append_log(state, stream="stderr", source="lifecycle", text="检测到原沙箱主进程已意外退出，正在重新启动")
            await self._stop_locked(state, workspace, reason="主进程异常退出后自动重建")

        if state.handle is not None:
            await self._stop_locked(state, workspace, reason="重启前清理旧实例")

        # 并发上限控制（在获取驱动/拉起容器前淘汰最久未活跃实例，避免宿主机内存膨胀）
        await self._evict_lru_if_needed(project_id)

        driver, _ = await self.resolve_driver()
        state.driver = driver.name
        state.status = "starting"
        state.preview_ready = False
        state.error_message = None
        self._publish(state, "status", await self.status_dict(project_id, workspace))

        async def _on_log(stream: str, line: str) -> None:
            s: LogStreamName = "stderr" if stream == "stderr" else ("system" if stream == "system" else "stdout")
            src: LogSourceName = "lifecycle" if s == "system" else "preview"
            self._append_log(state, stream=s, source=src, text=line)

        started_t = time.monotonic()
        try:
            handle = await driver.start(
                project_id,
                workspace,
                command_override=command_override,
                on_log=_on_log,
            )
            state.handle = handle
            state.runtime_kind = handle.runtime_kind
            state.start_command = handle.start_command
            wait_sec = (
                45.0
                if ("npm install" in handle.start_command or "pip install" in handle.start_command)
                else 10.0
            )
            ready = await wait_port_ready(handle.proxy_host, handle.proxy_port, timeout_sec=wait_sec)
            if not await driver.is_handle_alive(handle):
                await driver.stop(handle)
                state.handle = None
                raise RuntimeError("沙箱主进程启动后提前退出，请查看控制台日志")
            state.preview_ready = ready
            state.status = "running"
            now_iso = _now_iso()
            now_m = asyncio.get_running_loop().time()
            state.started_at = now_iso
            state.started_mono = now_m
            state.last_active_at = now_iso
            state.last_active_mono = now_m
            duration_ms = int((time.monotonic() - started_t) * 1000)
            get_metrics().record_sandbox_start(duration_ms=duration_ms, ready=ready, ok=True)
            log_event(
                "sandbox.started",
                project_id=project_id,
                driver=driver.name,
                runtime_kind=handle.runtime_kind,
                ready=ready,
                duration_ms=duration_ms,
            )
            self._append_log(
                state,
                stream="system",
                source="lifecycle",
                text=(
                    f"沙箱已就绪（{driver.name} 驱动，代理端口 :{handle.proxy_port}）"
                    if ready
                    else f"沙箱已启动（{driver.name} 驱动），等待应用监听端口 :{handle.proxy_port}"
                ),
            )
        except Exception as exc:
            duration_ms = int((time.monotonic() - started_t) * 1000)
            state.status = "error"
            state.preview_ready = False
            state.error_message = str(exc)
            get_metrics().record_sandbox_start(duration_ms=duration_ms, ready=False, ok=False)
            log_event(
                "sandbox.start_failed",
                level="error",
                project_id=project_id,
                driver=state.driver,
                duration_ms=duration_ms,
                error=str(exc),
            )
            self._append_log(state, stream="stderr", source="lifecycle", text=f"沙箱启动失败：{exc}")
        snap = await self.status_dict(project_id, workspace)
        self._publish(state, "status", snap)
        return snap

    async def start(
        self,
        project_id: str,
        workspace: Path,
        *,
        command_override: str | None = None,
        force_restart: bool = False,
    ) -> dict[str, Any]:
        state = self._state_of(project_id)
        async with state.lock:
            return await self._start_locked(
                state,
                project_id,
                workspace,
                command_override=command_override,
                force_restart=force_restart,
            )

    async def stop(self, project_id: str, workspace: Path, *, reason: str = "用户手动停止") -> dict[str, Any]:
        state = self._state_of(project_id)
        async with state.lock:
            await self._stop_locked(state, workspace, reason=reason)
            snap = await self.status_dict(project_id, workspace)
            self._publish(state, "status", snap)
            return snap

    async def _stop_locked(self, state: ProjectSandboxState, workspace: Path, *, reason: str) -> None:
        if state.handle is None and state.status == "stopped":
            return
        state.status = "stopping"
        handle = state.handle
        state.handle = None
        state.preview_ready = False
        if handle is not None:
            drv = self._driver_for_handle(handle)
            try:
                await drv.stop(handle)
            except Exception as exc:
                self._append_log(state, stream="stderr", source="lifecycle", text=f"停机清理告警：{exc}")
        state.status = "stopped"
        state.started_at = None
        state.started_mono = None
        state.last_active_at = None
        state.last_active_mono = None
        self._append_log(state, stream="system", source="lifecycle", text=f"沙箱已停止（{reason}，工作区文件已保留）")

    async def exec_command(
        self,
        project_id: str,
        workspace: Path,
        command: str,
        *,
        timeout_sec: int | None = None,
        source: Literal["terminal", "agent"] = "terminal",
    ) -> dict[str, Any]:
        state = self._state_of(project_id)
        # 在项目锁内原子校验/按需唤醒并快照 handle，避免与 stop/restart 并发竞态
        async with state.lock:
            if state.status != "running" or state.handle is None:
                await self._start_locked(state, project_id, workspace)
                if state.status != "running" or state.handle is None:
                    raise RuntimeError(state.error_message or "沙箱启动失败，无法执行命令")
            else:
                drv_check = self._driver_for_handle(state.handle)
                if not await drv_check.is_handle_alive(state.handle):
                    await self._start_locked(state, project_id, workspace)
                    if state.status != "running" or state.handle is None:
                        raise RuntimeError(state.error_message or "沙箱重启失败，无法执行命令")
            handle = state.handle
            drv = self._driver_for_handle(handle)
            state.active_execs += 1
            self._touch(state)

        exec_id = uuid.uuid4().hex[:10]
        log_source: LogSourceName = "agent" if source == "agent" else "exec"
        prefix = "[agent $]" if source == "agent" else "$"
        self._append_log(state, stream="system", source=log_source, text=f"{prefix} {command}")

        async def _on_log(stream: str, line: str) -> None:
            s: LogStreamName = "stderr" if stream == "stderr" else "stdout"
            self._append_log(state, stream=s, source=log_source, text=line)

        try:
            effective_timeout = max(
                2,
                min(120, int(timeout_sec or self.settings.sandbox_exec_timeout_sec)),
            )
            outcome: ExecOutcome = await drv.exec_command(
                handle,
                project_id,
                workspace,
                command,
                timeout_sec=effective_timeout,
                on_log=_on_log,
            )
            self._touch(state)
            self._append_log(
                state,
                stream="system" if outcome.exit_code == 0 else "stderr",
                source=log_source,
                text=f"命令结束（exit={outcome.exit_code} · {outcome.duration_ms}ms）",
            )
            return {
                "exec_id": exec_id,
                "command": command,
                "exit_code": outcome.exit_code,
                "stdout": outcome.stdout,
                "stderr": outcome.stderr,
                "duration_ms": outcome.duration_ms,
                "timed_out": outcome.timed_out,
                "truncated": outcome.truncated,
            }
        finally:
            state.active_execs = max(0, state.active_execs - 1)

    def get_logs(self, project_id: str) -> list[dict[str, Any]]:
        state = self._state_of(project_id)
        return [entry.to_dict() for entry in state.logs]

    def clear_logs(self, project_id: str) -> None:
        state = self._state_of(project_id)
        state.logs.clear()

    def subscribe(self, project_id: str) -> tuple[list[dict[str, Any]], asyncio.Queue]:
        state = self._state_of(project_id)
        replay = [entry.to_dict() for entry in state.logs]
        q: asyncio.Queue = asyncio.Queue(maxsize=500)
        state.subscribers.append(q)
        return replay, q

    def unsubscribe(self, project_id: str, q: asyncio.Queue) -> None:
        state = self._states.get(project_id)
        if state is None:
            return
        try:
            state.subscribers.remove(q)
        except ValueError:
            pass

    async def reap_idle_once(self) -> list[str]:
        """巡检运行中沙箱：检测主进程崩溃并回收超过空闲阈值的实例（工作区文件完好保留）。"""
        now_m = asyncio.get_running_loop().time()
        timeout = float(self.settings.sandbox_idle_timeout_sec)
        reaped: list[str] = []
        for pid, state in list(self._states.items()):
            if state.status != "running":
                continue
            ws = self.settings.workspace_of(pid)
            handle = state.handle
            if handle is not None:
                drv = self._driver_for_handle(handle)
                if not await drv.is_handle_alive(handle):
                    get_metrics().record_sandbox_crash()
                    log_event("sandbox.crash_detected", level="warning", project_id=pid, driver=handle.driver, phase="reaper")
                    await self.stop(pid, ws, reason="主进程意外退出")
                    reaped.append(pid)
                    continue
            if state.active_execs > 0 or state.last_active_mono is None:
                continue
            if now_m - state.last_active_mono >= timeout:
                await self.stop(pid, ws, reason=f"空闲超时 {int(timeout)}s 自动休眠")
                get_metrics().record_sandbox_idle_reap()
                log_event("sandbox.idle_reaped", project_id=pid, idle_timeout_sec=int(timeout))
                reaped.append(pid)
        return reaped

    def start_reaper(self) -> None:
        if self._reaper_task is not None and not self._reaper_task.done():
            return

        async def _loop() -> None:
            while True:
                await asyncio.sleep(15.0)
                try:
                    await self.reap_idle_once()
                except Exception:
                    pass

        self._reaper_task = asyncio.create_task(_loop())

    async def shutdown_all(self) -> None:
        if self._reaper_task is not None:
            self._reaper_task.cancel()
            try:
                await self._reaper_task
            except asyncio.CancelledError:
                pass
            self._reaper_task = None
        for pid, state in list(self._states.items()):
            if state.status != "stopped" or state.handle is not None:
                ws = self.settings.workspace_of(pid)
                await self.stop(pid, ws, reason="服务关闭")


_MANAGER: SandboxManager | None = None


def get_sandbox_manager() -> SandboxManager:
    global _MANAGER
    if _MANAGER is None:
        _MANAGER = SandboxManager()
    return _MANAGER


def reset_sandbox_manager_for_tests(manager: SandboxManager | None = None) -> None:
    global _MANAGER
    _MANAGER = manager
