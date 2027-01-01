"""轻量可观测性：结构化 JSON 日志 + 内存运行指标聚合（零外部依赖）。

安全纪律：任何包含密钥/令牌/密码关键词的字段名在输出日志前自动脱敏。
"""

from __future__ import annotations

import json
import sys
import threading
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any

_SECRET_FIELD_TOKENS = (
    "token",
    "secret",
    "password",
    "passwd",
    "api_key",
    "apikey",
    "authorization",
    "cookie",
    "private_key",
)


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds")


def sanitize_log_fields(fields: dict[str, Any]) -> dict[str, Any]:
    """脱敏可能包含敏感凭证的日志字段，确保绝不泄露密钥。"""
    clean: dict[str, Any] = {}
    for key, value in fields.items():
        lower = str(key).lower()
        if any(tok in lower for tok in _SECRET_FIELD_TOKENS):
            clean[key] = "[REDACTED]"
        elif isinstance(value, dict):
            clean[key] = sanitize_log_fields(value)
        else:
            clean[key] = value
    return clean


def log_event(event: str, *, level: str = "info", **fields: Any) -> dict[str, Any]:
    """向 stderr 输出单行结构化 JSON 日志，并返回已记录的负载。"""
    record: dict[str, Any] = {
        "ts": _utc_now(),
        "level": level,
        "event": event,
        **sanitize_log_fields(fields),
    }
    try:
        sys.stderr.write(json.dumps(record, ensure_ascii=False, default=str) + "\n")
    except OSError:
        pass
    return record


@dataclass
class MetricsCollector:
    """线程安全的轻量运行指标聚合器（供 /api/health 与排障读取）。"""

    _lock: threading.Lock = field(default_factory=threading.Lock, repr=False)

    # 沙箱指标
    sandbox_starts_total: int = 0
    sandbox_starts_failed: int = 0
    sandbox_ready_total: int = 0
    sandbox_crashes_detected: int = 0
    sandbox_orphans_cleaned: int = 0
    sandbox_lru_evictions: int = 0
    sandbox_idle_reaps: int = 0
    _sandbox_start_ms_sum: int = 0
    _sandbox_start_ms_count: int = 0
    sandbox_last_start_ms: int | None = None

    # Agent 构建指标
    agent_runs_total: int = 0
    agent_runs_succeeded: int = 0
    agent_runs_failed: int = 0
    agent_runs_canceled: int = 0
    _agent_duration_ms_sum: int = 0
    _agent_first_action_ms_sum: int = 0
    _agent_first_action_ms_count: int = 0
    agent_last_first_action_ms: int | None = None

    # 启动自愈指标
    dangling_turns_recovered: int = 0

    def record_sandbox_start(self, *, duration_ms: int, ready: bool, ok: bool) -> None:
        with self._lock:
            self.sandbox_starts_total += 1
            if ok:
                self._sandbox_start_ms_sum += max(0, int(duration_ms))
                self._sandbox_start_ms_count += 1
                self.sandbox_last_start_ms = max(0, int(duration_ms))
                if ready:
                    self.sandbox_ready_total += 1
            else:
                self.sandbox_starts_failed += 1

    def record_sandbox_crash(self) -> None:
        with self._lock:
            self.sandbox_crashes_detected += 1

    def record_sandbox_orphans_cleaned(self, count: int) -> None:
        if count <= 0:
            return
        with self._lock:
            self.sandbox_orphans_cleaned += int(count)

    def record_sandbox_lru_eviction(self) -> None:
        with self._lock:
            self.sandbox_lru_evictions += 1

    def record_sandbox_idle_reap(self, count: int = 1) -> None:
        if count <= 0:
            return
        with self._lock:
            self.sandbox_idle_reaps += int(count)

    def record_agent_run(
        self,
        *,
        outcome: str,
        duration_ms: int,
        first_action_ms: int | None = None,
    ) -> None:
        with self._lock:
            self.agent_runs_total += 1
            if outcome == "succeeded":
                self.agent_runs_succeeded += 1
            elif outcome == "canceled":
                self.agent_runs_canceled += 1
            else:
                self.agent_runs_failed += 1
            self._agent_duration_ms_sum += max(0, int(duration_ms))
            if first_action_ms is not None:
                val = max(0, int(first_action_ms))
                self._agent_first_action_ms_sum += val
                self._agent_first_action_ms_count += 1
                self.agent_last_first_action_ms = val

    def record_dangling_turns_recovered(self, count: int) -> None:
        if count <= 0:
            return
        with self._lock:
            self.dangling_turns_recovered += int(count)

    def snapshot(self, *, active_sandboxes: int | None = None, max_sandboxes: int | None = None) -> dict[str, Any]:
        with self._lock:
            avg_start_ms = (
                int(round(self._sandbox_start_ms_sum / self._sandbox_start_ms_count))
                if self._sandbox_start_ms_count > 0
                else None
            )
            avg_run_ms = (
                int(round(self._agent_duration_ms_sum / self.agent_runs_total))
                if self.agent_runs_total > 0
                else None
            )
            avg_first_action_ms = (
                int(round(self._agent_first_action_ms_sum / self._agent_first_action_ms_count))
                if self._agent_first_action_ms_count > 0
                else None
            )
            sandbox_block: dict[str, Any] = {
                "starts_total": self.sandbox_starts_total,
                "starts_failed": self.sandbox_starts_failed,
                "ready_total": self.sandbox_ready_total,
                "crashes_detected": self.sandbox_crashes_detected,
                "orphans_cleaned": self.sandbox_orphans_cleaned,
                "lru_evictions": self.sandbox_lru_evictions,
                "idle_reaps": self.sandbox_idle_reaps,
                "avg_start_ms": avg_start_ms,
                "last_start_ms": self.sandbox_last_start_ms,
            }
            if active_sandboxes is not None:
                sandbox_block["active"] = active_sandboxes
            if max_sandboxes is not None:
                sandbox_block["max_concurrent"] = max_sandboxes
            return {
                "sandbox": sandbox_block,
                "agent": {
                    "runs_total": self.agent_runs_total,
                    "runs_succeeded": self.agent_runs_succeeded,
                    "runs_failed": self.agent_runs_failed,
                    "runs_canceled": self.agent_runs_canceled,
                    "avg_duration_ms": avg_run_ms,
                    "avg_first_action_ms": avg_first_action_ms,
                    "last_first_action_ms": self.agent_last_first_action_ms,
                },
                "recovery": {
                    "dangling_turns_recovered": self.dangling_turns_recovered,
                },
            }


_METRICS = MetricsCollector()


def get_metrics() -> MetricsCollector:
    return _METRICS


def reset_metrics_for_tests() -> MetricsCollector:
    global _METRICS
    _METRICS = MetricsCollector()
    return _METRICS
