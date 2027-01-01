"""P1/P2 可靠性与可观测性单元测试（纯标准库，可在无第三方依赖环境及 pytest 下直接运行）。"""

from __future__ import annotations

import ast
import ipaddress
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from app import config, db
from app.telemetry import MetricsCollector, sanitize_log_fields


class ReliabilityTests(unittest.TestCase):
    def test_reconcile_dangling_turns_recovers_only_interrupted_projects_idempotently(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            old_dir = os.environ.get("ATOMS_DATA_DIR")
            os.environ["ATOMS_DATA_DIR"] = td
            config.get_settings.cache_clear()
            try:
                db.init()
                conn = db.get_conn()
                now = db.now_iso()
                try:
                    # p-dangling: 末尾悬空 user 消息（重启中断）
                    conn.execute(
                        "INSERT INTO projects(id, name, mode, created_at, updated_at) VALUES (?,?,?,?,?)",
                        ("p-dangling", "中断项目", "engineer", now, now),
                    )
                    conn.execute(
                        "INSERT INTO messages(project_id, role, content, created_at) VALUES (?,?,?,?)",
                        ("p-dangling", "user", "帮我写个工单系统", now),
                    )

                    # p-ok: 正常已完成（user + assistant）
                    conn.execute(
                        "INSERT INTO projects(id, name, mode, created_at, updated_at) VALUES (?,?,?,?,?)",
                        ("p-ok", "正常项目", "engineer", now, now),
                    )
                    conn.execute(
                        "INSERT INTO messages(project_id, role, content, created_at) VALUES (?,?,?,?)",
                        ("p-ok", "user", "写个页面", now),
                    )
                    conn.execute(
                        "INSERT INTO messages(project_id, role, content, created_at) VALUES (?,?,?,?)",
                        ("p-ok", "assistant", "已完成", now),
                    )
                    conn.commit()
                finally:
                    conn.close()

                recovered = db.reconcile_dangling_turns()
                self.assertEqual(recovered, 1)

                # 第二次执行幂等，不再重复插入
                self.assertEqual(db.reconcile_dangling_turns(), 0)

                conn = db.get_conn()
                try:
                    rows_d = conn.execute(
                        "SELECT role, content, events_json FROM messages WHERE project_id=? ORDER BY id",
                        ("p-dangling",),
                    ).fetchall()
                    self.assertEqual([r["role"] for r in rows_d], ["user", "assistant"])
                    self.assertIn("意外中断", rows_d[1]["content"])
                    events = json.loads(rows_d[1]["events_json"])
                    self.assertEqual(events[0]["type"], "RUN_ERROR")
                    self.assertEqual(events[0]["code"], "server_restarted")

                    rows_ok = conn.execute(
                        "SELECT role FROM messages WHERE project_id=? ORDER BY id",
                        ("p-ok",),
                    ).fetchall()
                    self.assertEqual([r["role"] for r in rows_ok], ["user", "assistant"])
                finally:
                    conn.close()
            finally:
                if old_dir is None:
                    os.environ.pop("ATOMS_DATA_DIR", None)
                else:
                    os.environ["ATOMS_DATA_DIR"] = old_dir
                config.get_settings.cache_clear()

    def test_extract_client_ip_respects_trust_proxy_headers_flag(self) -> None:
        main_path = Path(__file__).resolve().parent.parent / "app" / "main.py"
        tree = ast.parse(main_path.read_text(encoding="utf-8"))
        ns: dict = {"ipaddress": ipaddress, "Scope": dict}
        for node in tree.body:
            if isinstance(node, ast.FunctionDef) and node.name == "extract_client_ip":
                mod = ast.Module(body=[node], type_ignores=[])
                exec(compile(mod, str(main_path), "exec"), ns)

        extract_ip = ns["extract_client_ip"]
        scope = {
            "client": ("10.0.0.2", 54321),
            "headers": [
                (b"x-forwarded-for", b"203.0.113.42, 10.0.0.2"),
                (b"x-real-ip", b"198.51.100.7"),
            ],
        }
        # 默认不信任转发头，防止伪造 X-Forwarded-For 绕过限流
        self.assertEqual(extract_ip(scope, trust_proxy_headers=False), "10.0.0.2")
        # 显式开启信任反代头后取首个合法客户端 IP
        self.assertEqual(extract_ip(scope, trust_proxy_headers=True), "203.0.113.42")

        # 伪造非法字符串头时安全回退直连 IP
        bad_scope = {
            "client": ("10.0.0.2", 54321),
            "headers": [(b"x-forwarded-for", b"not-an-ip, <script>")],
        }
        self.assertEqual(extract_ip(bad_scope, trust_proxy_headers=True), "10.0.0.2")

    def test_chat_reserves_project_lock_before_awaiting_semaphore(self) -> None:
        chat_src = (Path(__file__).resolve().parent.parent / "app" / "chat.py").read_text(encoding="utf-8")
        reserve_pos = chat_src.index("runs.RUNS[pid] = run_state")
        acquire_pos = chat_src.index("await semaphore.acquire()")
        self.assertLess(reserve_pos, acquire_pos)

    def test_telemetry_metrics_and_secret_redaction(self) -> None:
        collector = MetricsCollector()
        collector.record_sandbox_start(duration_ms=420, ready=True, ok=True)
        collector.record_sandbox_start(duration_ms=180, ready=True, ok=True)
        collector.record_sandbox_start(duration_ms=50, ready=False, ok=False)
        collector.record_sandbox_crash()
        collector.record_sandbox_orphans_cleaned(2)
        collector.record_sandbox_lru_eviction()
        collector.record_sandbox_idle_reap()
        collector.record_agent_run(outcome="succeeded", duration_ms=12000, first_action_ms=2400)
        collector.record_agent_run(outcome="failed", duration_ms=3000, first_action_ms=None)
        collector.record_dangling_turns_recovered(1)

        snap = collector.snapshot(active_sandboxes=2, max_sandboxes=4)
        self.assertEqual(snap["sandbox"]["starts_total"], 3)
        self.assertEqual(snap["sandbox"]["starts_failed"], 1)
        self.assertEqual(snap["sandbox"]["ready_total"], 2)
        self.assertEqual(snap["sandbox"]["avg_start_ms"], 300)
        self.assertEqual(snap["sandbox"]["crashes_detected"], 1)
        self.assertEqual(snap["sandbox"]["orphans_cleaned"], 2)
        self.assertEqual(snap["sandbox"]["lru_evictions"], 1)
        self.assertEqual(snap["sandbox"]["active"], 2)
        self.assertEqual(snap["sandbox"]["max_concurrent"], 4)
        self.assertEqual(snap["agent"]["runs_total"], 2)
        self.assertEqual(snap["agent"]["avg_first_action_ms"], 2400)
        self.assertEqual(snap["recovery"]["dangling_turns_recovered"], 1)

        redacted = sanitize_log_fields(
            {
                "project_id": "p1",
                "anthropic_auth_token": "sk-secret",
                "nested": {"api_key": "k-123", "ok": True},
            }
        )
        self.assertEqual(redacted["project_id"], "p1")
        self.assertEqual(redacted["anthropic_auth_token"], "[REDACTED]")
        self.assertEqual(redacted["nested"]["api_key"], "[REDACTED]")
        self.assertTrue(redacted["nested"]["ok"])


if __name__ == "__main__":
    unittest.main()
