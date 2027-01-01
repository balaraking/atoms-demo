"""独立后端执行沙箱单元测试（策略、双驱动探测降级、空闲回收与流解码）。"""

from __future__ import annotations

import asyncio
import struct
import tempfile
import unittest
from pathlib import Path

import sys

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from app.config import Settings
from app.sandbox.drivers import DockerSiblingDriver, _demux_docker_stream
from app.sandbox.manager import SandboxManager
from app.sandbox.policy import (
    build_safe_env,
    detect_runtime_spec,
    requires_sandbox,
    scrub_output,
    validate_sandbox_command,
)


class _UnavailableDockerDriver:
    name = "docker"

    async def is_available(self) -> bool:
        return False


class SandboxPolicyTests(unittest.TestCase):
    def test_build_safe_env_strips_host_secrets(self) -> None:
        env = build_safe_env(
            {"PORT": "4173", "ANTHROPIC_AUTH_TOKEN": "leak-1", "CUSTOM_OK": "yes"},
            source_env={
                "PATH": "/usr/bin:/bin",
                "ANTHROPIC_AUTH_TOKEN": "sk-secret",
                "OPENAI_API_KEY": "sk-openai",
                "AWS_SECRET_ACCESS_KEY": "aws-secret",
            },
        )
        self.assertEqual(env["PORT"], "4173")
        self.assertEqual(env["CUSTOM_OK"], "yes")
        self.assertEqual(env["HOME"], "/tmp")
        self.assertNotIn("ANTHROPIC_AUTH_TOKEN", env)
        self.assertNotIn("OPENAI_API_KEY", env)
        self.assertNotIn("AWS_SECRET_ACCESS_KEY", env)

    def test_validate_sandbox_command_blocks_escapes_and_allows_dev_cmds(self) -> None:
        for bad in (
            "",
            "sudo ls",
            "docker ps",
            "cat /proc/self/environ",
            "cat /etc/shadow",
            "ls ../../etc/passwd",
            "rm -rf /",
            "pkill -f server.py",
            "kill -15 123",
            "python3 -c \"import os; [os.kill(int(p),15) for p in os.listdir('/proc') if p.isdigit()]\"",
        ):
            ok, reason = validate_sandbox_command(bad, strict_subprocess=True)
            self.assertFalse(ok, f"应当拦截危险命令：{bad}")
            self.assertTrue(reason)

        for good in ("ls -la", "python3 --version", "echo hello", "npm run build"):
            ok, reason = validate_sandbox_command(good, strict_subprocess=True)
            self.assertTrue(ok, f"不应误杀正常命令 {good}：{reason}")

    def test_detect_runtime_spec(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            ws = Path(td)
            (ws / "index.html").write_text("<h1>Hi</h1>", encoding="utf-8")
            static_spec = detect_runtime_spec(ws, port=4173)
            self.assertEqual(static_spec.kind, "static")
            self.assertFalse(requires_sandbox(ws))

            (ws / "backend").mkdir()
            (ws / "backend" / "server.py").write_text("print('ok')", encoding="utf-8")
            (ws / "requirements.txt").write_text("flask==3.1.0\n", encoding="utf-8")
            py_spec = detect_runtime_spec(ws, port=4173)
            self.assertEqual(py_spec.kind, "python")
            self.assertIn("backend/server.py", py_spec.start_command)
            self.assertIn("--target ./.pylibs -r requirements.txt", py_spec.start_command)
            self.assertTrue(requires_sandbox(ws))

            (ws / "package.json").write_text(
                '{"name":"demo","dependencies":{"express":"^4.21.0"},"scripts":{"dev":"vite","build":"vite build","test":"vitest"}}',
                encoding="utf-8",
            )
            node_spec = detect_runtime_spec(ws, port=4173)
            self.assertEqual(node_spec.kind, "node")
            self.assertIn("npm install --no-audit --no-fund", node_spec.start_command)
            self.assertIn(".atoms-deps-hash", node_spec.start_command)
            self.assertIn("npm run dev -- --host 127.0.0.1 --port 4173", node_spec.start_command)
            self.assertTrue(requires_sandbox(ws))
            # 确保生成的哈希重装命令也能通过受限子进程安全校验
            ok_node, reason_node = validate_sandbox_command(node_spec.start_command, strict_subprocess=True)
            self.assertTrue(ok_node, reason_node)
            ok_py, reason_py = validate_sandbox_command(py_spec.start_command, strict_subprocess=True)
            self.assertTrue(ok_py, reason_py)

    def test_dependency_hash_changes_on_dep_update_only(self) -> None:
        from app.sandbox.policy import compute_node_deps_hash, compute_python_reqs_hash

        h1 = compute_node_deps_hash({"name": "a", "scripts": {"start": "node a.js"}, "dependencies": {"express": "4.21.0"}})
        h2 = compute_node_deps_hash({"name": "b", "scripts": {"start": "node b.js"}, "dependencies": {"express": "4.21.0"}})
        h3 = compute_node_deps_hash({"name": "b", "scripts": {"start": "node b.js"}, "dependencies": {"express": "4.21.0", "cors": "2.8.5"}})
        self.assertEqual(h1, h2)
        self.assertNotEqual(h1, h3)

        p1 = compute_python_reqs_hash("# comment\nflask==3.1.0\n\n")
        p2 = compute_python_reqs_hash("flask==3.1.0\n")
        p3 = compute_python_reqs_hash("flask==3.1.0\nrequests==2.32.0\n")
        self.assertEqual(p1, p2)
        self.assertNotEqual(p1, p3)

    def test_docker_mount_strategy_and_stream_demux(self) -> None:
        import io
        from app.sandbox.drivers import _iter_docker_stream_frames

        drv = DockerSiblingDriver(
            docker_host="http://docker-proxy:2375",
            image="node:22-alpine",
            network="atoms-sandbox-net",
            data_volume="atoms-data",
            host_data_dir="",
            data_dir=Path("/data"),
        )
        # 默认使用 VolumeOptions.Subpath 仅挂载当前项目工作区到 /workspace
        mounts, workdir = drv._build_mounts("proj-1", Path("/data/workspaces/proj-1"))
        self.assertEqual(mounts[0]["Type"], "volume")
        self.assertEqual(mounts[0]["Source"], "atoms-data")
        self.assertEqual(mounts[0]["Target"], "/workspace")
        self.assertEqual(mounts[0]["VolumeOptions"]["Subpath"], "workspaces/proj-1")
        self.assertEqual(workdir, "/workspace")

        # 显式关闭 subpath 回退旧版共享卷挂载
        legacy_mounts, legacy_workdir = drv._build_mounts(
            "proj-1", Path("/data/workspaces/proj-1"), use_subpath=False
        )
        self.assertEqual(legacy_mounts[0]["Target"], "/data")
        self.assertEqual(legacy_workdir, "/data/workspaces/proj-1")

        # Docker multiplexed stdout(1) + stderr(2)
        payload = (
            struct.pack(">B3xI", 1, 5) + b"hello" + struct.pack(">B3xI", 2, 4) + b"oops"
        )
        out, err = _demux_docker_stream(payload)
        self.assertEqual(out, "hello")
        self.assertEqual(err, "oops")

        frames = list(_iter_docker_stream_frames(io.BytesIO(payload)))
        self.assertEqual(frames, [("stdout", "hello"), ("stderr", "oops")])

    def test_scrub_output_redacts_workspace_path(self) -> None:
        cleaned, trunc = scrub_output(
            "error at /secret/data/workspaces/p1/app.js",
            workspace=Path("/secret/data/workspaces/p1"),
            data_dir=Path("/secret/data"),
        )
        self.assertFalse(trunc)
        self.assertEqual(cleaned, "error at /workspace/app.js")

        # data_dir == /data 时不应误伤项目内的 ./data/app.db 与 /data/app.db
        cleaned_db, _ = scrub_output(
            "db=/data/workspaces/p1/data/app.db find=./data/app.db GET /data/app.db",
            workspace=Path("/data/workspaces/p1"),
            data_dir=Path("/data"),
        )
        self.assertEqual(
            cleaned_db,
            "db=/workspace/data/app.db find=./data/app.db GET /data/app.db",
        )


class SandboxManagerLifecycleTests(unittest.IsolatedAsyncioTestCase):
    async def test_auto_fallback_start_exec_reap_preserves_files(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            data_dir = Path(td)
            settings = Settings(
                data_dir=data_dir,
                sandbox_mode="auto",
                sandbox_idle_timeout_sec=1,
                sandbox_exec_timeout_sec=10,
            )
            settings.ensure_dirs()
            ws = settings.workspace_of("p-demo")
            ws.mkdir(parents=True, exist_ok=True)
            (ws / "index.html").write_text("<html><body>hello sandbox</body></html>", encoding="utf-8")

            mgr = SandboxManager(
                settings=settings,
                docker_driver=_UnavailableDockerDriver(),  # type: ignore[arg-type]
            )
            try:
                status = await mgr.start("p-demo", ws)
                self.assertEqual(status["driver"], "subprocess")
                self.assertFalse(status["docker_available"])
                self.assertEqual(status["status"], "running")
                self.assertTrue(status["preview_ready"])
                self.assertIsNotNone(status["preview_port"])

                exec_res = await mgr.exec_command("p-demo", ws, "ls -1 && echo SANDBOX_OK")
                self.assertEqual(exec_res["exit_code"], 0)
                self.assertIn("index.html", exec_res["stdout"])
                self.assertIn("SANDBOX_OK", exec_res["stdout"])

                # 确认空闲自动回收不删除工作区文件
                await asyncio.sleep(1.1)
                reaped = await mgr.reap_idle_once()
                self.assertEqual(reaped, ["p-demo"])
                after = await mgr.status_dict("p-demo", ws)
                self.assertEqual(after["status"], "stopped")
                self.assertTrue((ws / "index.html").is_file())
            finally:
                await mgr.shutdown_all()

    async def test_lru_eviction_enforces_max_concurrent_sandboxes(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            data_dir = Path(td)
            settings = Settings(
                data_dir=data_dir,
                sandbox_mode="subprocess",
                sandbox_idle_timeout_sec=600,
                sandbox_max_concurrent=2,
            )
            settings.ensure_dirs()
            mgr = SandboxManager(
                settings=settings,
                docker_driver=_UnavailableDockerDriver(),  # type: ignore[arg-type]
            )
            try:
                for pid in ("p1", "p2", "p3"):
                    ws = settings.workspace_of(pid)
                    ws.mkdir(parents=True, exist_ok=True)
                    (ws / "index.html").write_text(f"<h1>{pid}</h1>", encoding="utf-8")

                await mgr.start("p1", settings.workspace_of("p1"))
                await asyncio.sleep(0.05)
                await mgr.start("p2", settings.workspace_of("p2"))
                await asyncio.sleep(0.05)
                # 触摸 p1 使 p2 成为最久未活跃实例
                mgr.touch("p1")
                await asyncio.sleep(0.05)
                await mgr.start("p3", settings.workspace_of("p3"))

                s1 = await mgr.status_dict("p1", settings.workspace_of("p1"))
                s2 = await mgr.status_dict("p2", settings.workspace_of("p2"))
                s3 = await mgr.status_dict("p3", settings.workspace_of("p3"))
                self.assertEqual(s1["status"], "running")
                self.assertEqual(s2["status"], "stopped")
                self.assertEqual(s3["status"], "running")
                self.assertEqual(mgr.active_count(), 2)
                self.assertTrue((settings.workspace_of("p2") / "index.html").is_file())
            finally:
                await mgr.shutdown_all()

    async def test_docker_orphan_cleanup_and_crash_detection(self) -> None:
        import json
        from app.sandbox.drivers import RunningHandle

        calls: list[tuple[str, str]] = []

        class _FakeDockerClient:
            def __init__(self) -> None:
                self.running = True

            def ping(self) -> bool:
                return True

            def request(self, method: str, path: str, *, body=None, timeout=None):
                calls.append((method, path))
                if method == "GET" and path.startswith("/containers/json"):
                    payload = [
                        {"Id": "aaaa111122223333", "Names": ["/atoms-sbx-orphan1"]},
                        {"Id": "bbbb444455556666", "Names": ["/atoms-sbx-orphan2"]},
                    ]
                    return 200, json.dumps(payload).encode("utf-8")
                if method == "GET" and path.endswith("/json"):
                    return 200, json.dumps({"State": {"Running": self.running}}).encode("utf-8")
                return 204, b""

        with tempfile.TemporaryDirectory() as td:
            data_dir = Path(td)
            settings = Settings(data_dir=data_dir, sandbox_mode="auto", sandbox_idle_timeout_sec=600)
            settings.ensure_dirs()
            drv = DockerSiblingDriver(
                docker_host="http://docker-proxy:2375",
                image="atoms-sandbox:local",
                network="atoms-sandbox-net",
                data_volume="atoms-data",
                host_data_dir="",
                data_dir=data_dir,
            )
            fake_client = _FakeDockerClient()
            drv.client = fake_client  # type: ignore[assignment]
            mgr = SandboxManager(settings=settings, docker_driver=drv)

            cleaned = await mgr.cleanup_orphans()
            self.assertEqual(cleaned, ["atoms-sbx-orphan1", "atoms-sbx-orphan2"])

            # 模拟运行中的 Docker 容器意外退出，reap_idle_once 应立即检测并标为 stopped
            st = mgr._state_of("p-crash")
            st.driver = "docker"
            st.status = "running"
            st.preview_ready = True
            st.last_active_mono = asyncio.get_running_loop().time()
            st.handle = RunningHandle(
                project_id="p-crash",
                driver="docker",
                runtime_kind="python",
                start_command="python3 backend/server.py",
                proxy_host="atoms-sbx-p-crash",
                proxy_port=4173,
                container_id="deadbeef1234",
            )
            fake_client.running = False
            reaped = await mgr.reap_idle_once()
            self.assertEqual(reaped, ["p-crash"])
            self.assertEqual(st.status, "stopped")
            self.assertIsNone(st.handle)

    def test_proxy_head_falls_back_to_get_on_501(self) -> None:
        from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
        import http.client
        import threading
        import ast

        class NoHeadHandler(BaseHTTPRequestHandler):
            def log_message(self, fmt, *args):
                return

            def do_GET(self):
                body = b"<!doctype html><html><title>Ticket</title></html>"
                self.send_response(200)
                self.send_header("Content-Type", "text/html; charset=utf-8")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

        router_path = Path(__file__).resolve().parent.parent / "app" / "sandbox" / "router.py"
        tree = ast.parse(router_path.read_text(encoding="utf-8"))
        ns: dict = {"http": http}
        for node in tree.body:
            if isinstance(node, ast.FunctionDef) and node.name in (
                "_forward_http",
                "_forward_http_with_head_fallback",
            ):
                mod = ast.Module(body=[node], type_ignores=[])
                exec(compile(mod, str(router_path), "exec"), ns)

        srv = ThreadingHTTPServer(("127.0.0.1", 0), NoHeadHandler)
        port = srv.server_address[1]
        t = threading.Thread(target=srv.serve_forever, daemon=True)
        t.start()
        try:
            status, headers, _ = ns["_forward_http_with_head_fallback"](
                "127.0.0.1", port, "HEAD", "/", {}, b""
            )
            self.assertEqual(status, 200)
            hdr_map = {k.lower(): v for k, v in headers}
            self.assertIn("text/html", hdr_map.get("content-type", ""))
        finally:
            srv.shutdown()
            srv.server_close()


if __name__ == "__main__":
    unittest.main()
