"""沙箱底层双驱动：Docker 兄弟容器驱动（支持 Socket Proxy）+ 受限子进程降级驱动。

关键设计：
- 零额外三方依赖：Docker Engine HTTP API 直接使用 Python 标准库 http.client（支持 TCP Proxy 与 Unix Socket）
- 解决 Docker 内再起沙箱的经典问题：
  1. 不要求 --privileged 的 DinD，采用 Sibling Container（兄弟容器）
  2. 支持 DOCKER_HOST=http://docker-proxy:2375（非 root 主容器无权限冲突）
  3. 通过命名卷 / 配置化宿主路径映射工作区，避免容器内路径挂载为空目录
  4. 无 Docker 引擎时自动降级为受限子进程沙箱（白名单 env + 独立进程组 + 仅绑定 127.0.0.1 随机端口）
"""

from __future__ import annotations

import asyncio
import http.client
import json
import os
import signal
import socket
import struct
import threading
import time
import urllib.parse
from dataclasses import dataclass
from pathlib import Path
from typing import Awaitable, Callable, Iterator, Literal, Protocol

from .policy import build_safe_env, detect_runtime_spec, scrub_output, validate_sandbox_command

DriverName = Literal["docker", "subprocess"]
LogCallback = Callable[[str, str], Awaitable[None]]  # (stream, line)


@dataclass
class RunningHandle:
    project_id: str
    driver: DriverName
    runtime_kind: str
    start_command: str
    proxy_host: str
    proxy_port: int
    workdir: str = "/workspace"
    container_id: str | None = None
    pid: int | None = None
    process: asyncio.subprocess.Process | None = None
    reader_tasks: list[asyncio.Task] | None = None
    log_stop_event: threading.Event | None = None
    log_thread: threading.Thread | None = None
    log_conn: http.client.HTTPConnection | None = None


@dataclass
class ExecOutcome:
    exit_code: int
    stdout: str
    stderr: str
    duration_ms: int
    timed_out: bool
    truncated: bool


class SandboxDriver(Protocol):
    name: DriverName

    async def is_available(self) -> bool: ...

    async def start(
        self,
        project_id: str,
        workspace: Path,
        *,
        command_override: str | None,
        on_log: LogCallback,
    ) -> RunningHandle: ...

    async def exec_command(
        self,
        handle: RunningHandle | None,
        project_id: str,
        workspace: Path,
        command: str,
        *,
        timeout_sec: int,
        on_log: LogCallback,
    ) -> ExecOutcome: ...

    async def is_handle_alive(self, handle: RunningHandle) -> bool: ...

    async def stop(self, handle: RunningHandle) -> None: ...


def _pick_free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


async def wait_port_ready(host: str, port: int, timeout_sec: float = 12.0) -> bool:
    """轮询沙箱预览端口是否开始接受 TCP 连接。"""
    deadline = time.monotonic() + timeout_sec
    while time.monotonic() < deadline:
        try:
            reader, writer = await asyncio.wait_for(asyncio.open_connection(host, port), timeout=0.6)
            writer.close()
            await writer.wait_closed()
            return True
        except OSError:
            await asyncio.sleep(0.2)
    return False


# ---- Docker Engine 轻量客户端（支持 http:// Socket Proxy 与 unix:// Socket） ----


class _UnixHTTPConnection(http.client.HTTPConnection):
    def __init__(self, socket_path: str, timeout: float = 15.0) -> None:
        super().__init__("localhost", timeout=timeout)
        self._socket_path = socket_path

    def connect(self) -> None:
        sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        sock.settimeout(self.timeout)
        sock.connect(self._socket_path)
        self.sock = sock


class DockerEngineClient:
    """基于标准库的极简 Docker Engine API 客户端。"""

    def __init__(self, docker_host: str, timeout: float = 15.0) -> None:
        self.docker_host = (docker_host or "").strip() or "unix:///var/run/docker.sock"
        self.timeout = timeout

    def _open(self, timeout: float | None = None) -> http.client.HTTPConnection:
        t = timeout if timeout is not None else self.timeout
        if self.docker_host.startswith("unix://"):
            return _UnixHTTPConnection(self.docker_host[len("unix://") :], timeout=t)
        parsed = urllib.parse.urlparse(
            self.docker_host if "://" in self.docker_host else f"http://{self.docker_host}"
        )
        host = parsed.hostname or "127.0.0.1"
        port = parsed.port or 2375
        return http.client.HTTPConnection(host, port, timeout=t)

    def request(
        self,
        method: str,
        path: str,
        *,
        body: dict | None = None,
        timeout: float | None = None,
    ) -> tuple[int, bytes]:
        conn = self._open(timeout=timeout)
        try:
            headers: dict[str, str] = {}
            payload: bytes | None = None
            if body is not None:
                payload = json.dumps(body).encode("utf-8")
                headers["Content-Type"] = "application/json"
            conn.request(method, path, body=payload, headers=headers)
            resp = conn.getresponse()
            return resp.status, resp.read()
        finally:
            conn.close()

    def ping(self) -> bool:
        try:
            status, body = self.request("GET", "/_ping", timeout=1.5)
            return status == 200 and body.strip() == b"OK"
        except OSError:
            return False


def _demux_docker_stream(raw: bytes) -> tuple[str, str]:
    """解析 Docker Engine non-TTY multiplexed stream（8 字节帧头：type + len）。"""
    stdout_parts: list[bytes] = []
    stderr_parts: list[bytes] = []
    idx = 0
    total = len(raw)
    while idx + 8 <= total:
        stream_type = raw[idx]
        frame_len = struct.unpack(">I", raw[idx + 4 : idx + 8])[0]
        idx += 8
        if stream_type not in (1, 2) or idx + frame_len > total:
            # 非标准多路复用流，整段按 stdout 兜底
            return raw.decode("utf-8", errors="replace"), ""
        chunk = raw[idx : idx + frame_len]
        idx += frame_len
        if stream_type == 2:
            stderr_parts.append(chunk)
        else:
            stdout_parts.append(chunk)
    if idx == 0 and raw:
        return raw.decode("utf-8", errors="replace"), ""
    return (
        b"".join(stdout_parts).decode("utf-8", errors="replace"),
        b"".join(stderr_parts).decode("utf-8", errors="replace"),
    )


def _read_exact(stream, size: int) -> bytes:
    """从阻塞字节流精确读取 size 字节；遇 EOF 返回已读字节。"""
    chunks: list[bytes] = []
    remaining = size
    while remaining > 0:
        piece = stream.read(remaining)
        if not piece:
            break
        chunks.append(piece)
        remaining -= len(piece)
    return b"".join(chunks)


def _iter_docker_stream_frames(stream) -> Iterator[tuple[str, str]]:
    """逐帧解析 Docker non-TTY multiplexed log stream，持续产出 (stdout|stderr, text)。"""
    while True:
        header = _read_exact(stream, 8)
        if not header:
            return
        if len(header) < 8:
            text = header.decode("utf-8", errors="replace")
            if text:
                yield "stdout", text
            return
        stream_type = header[0]
        frame_len = struct.unpack(">I", header[4:8])[0]
        if stream_type not in (1, 2) or frame_len > 8 * 1024 * 1024:
            # 非多路复用流（例如 TTY 模式）降级按行/块读取
            rest = header + (stream.read(4096) or b"")
            yield "stdout", rest.decode("utf-8", errors="replace")
            while True:
                chunk = stream.read(4096)
                if not chunk:
                    return
                yield "stdout", chunk.decode("utf-8", errors="replace")
        if frame_len == 0:
            continue
        payload = _read_exact(stream, frame_len)
        if not payload:
            return
        yield ("stderr" if stream_type == 2 else "stdout"), payload.decode("utf-8", errors="replace")


class DockerSiblingDriver:
    """Docker 兄弟容器驱动：通过 Socket Proxy 或宿主 Docker 引擎拉起隔离容器。"""

    name: DriverName = "docker"

    def __init__(
        self,
        *,
        docker_host: str,
        image: str,
        network: str,
        data_volume: str,
        host_data_dir: str,
        data_dir: Path,
        volume_subpath: bool = True,
        memory_mb: int = 512,
        cpus: float = 1.0,
        pids_limit: int = 128,
        internal_port: int = 4173,
    ) -> None:
        self.client = DockerEngineClient(docker_host)
        self.image = image
        self.network = network.strip()
        self.data_volume = data_volume.strip()
        self.volume_subpath = bool(volume_subpath)
        self.host_data_dir = host_data_dir.strip()
        self.data_dir = data_dir.resolve()
        self.memory_bytes = max(64, memory_mb) * 1024 * 1024
        self.nano_cpus = int(max(0.25, cpus) * 1_000_000_000)
        self.pids_limit = max(32, pids_limit)
        self.internal_port = internal_port
        self._ping_cache: tuple[float, bool] | None = None

    async def is_available(self) -> bool:
        now = time.monotonic()
        if self._ping_cache and now - self._ping_cache[0] < 15.0:
            return self._ping_cache[1]
        ok = await asyncio.to_thread(self.client.ping)
        self._ping_cache = (now, ok)
        return ok

    def _container_name(self, project_id: str) -> str:
        safe = "".join(ch if ch.isalnum() or ch in ("-", "_") else "-" for ch in project_id)[:40]
        return f"atoms-sbx-{safe}"

    def _build_mounts(
        self,
        project_id: str,
        workspace: Path,
        *,
        use_subpath: bool | None = None,
    ) -> tuple[list[dict], str]:
        """根据部署形态选择仅限当前项目工作区的挂载方式，防止跨项目或主库访问。"""
        if self.data_volume:
            subpath_enabled = self.volume_subpath if use_subpath is None else use_subpath
            if subpath_enabled:
                mounts = [
                    {
                        "Type": "volume",
                        "Source": self.data_volume,
                        "Target": "/workspace",
                        "ReadOnly": False,
                        "VolumeOptions": {"Subpath": f"workspaces/{project_id}"},
                    }
                ]
                return mounts, "/workspace"
            mounts = [
                {
                    "Type": "volume",
                    "Source": self.data_volume,
                    "Target": "/data",
                    "ReadOnly": False,
                }
            ]
            return mounts, f"/data/workspaces/{project_id}"
        if self.host_data_dir:
            host_ws = str(Path(self.host_data_dir) / "workspaces" / project_id)
            mounts = [
                {
                    "Type": "bind",
                    "Source": host_ws,
                    "Target": "/workspace",
                    "ReadOnly": False,
                }
            ]
            return mounts, "/workspace"
        mounts = [
            {
                "Type": "bind",
                "Source": str(workspace.resolve()),
                "Target": "/workspace",
                "ReadOnly": False,
            }
        ]
        return mounts, "/workspace"

    def _start_log_stream(
        self,
        cid: str,
        workspace: Path,
        on_log: LogCallback,
        loop: asyncio.AbstractEventLoop,
    ) -> tuple[threading.Event, threading.Thread, list[http.client.HTTPConnection | None]]:
        """在后台守护线程持续拉取 Docker 容器主进程 stdout/stderr 并推送到控制台。"""
        stop_event = threading.Event()
        conn_holder: list[http.client.HTTPConnection | None] = [None]

        def _dispatch(stream_name: str, line: str) -> None:
            cleaned, _ = scrub_output(line, workspace=workspace, data_dir=self.data_dir)
            if not cleaned or stop_event.is_set():
                return
            try:
                asyncio.run_coroutine_threadsafe(on_log(stream_name, cleaned), loop)
            except RuntimeError:
                pass

        def _reader() -> None:
            conn: http.client.HTTPConnection | None = None
            try:
                conn = self.client._open(timeout=None)
                conn_holder[0] = conn
                conn.request(
                    "GET",
                    f"/containers/{cid}/logs?stdout=true&stderr=true&follow=true&tail=100",
                )
                resp = conn.getresponse()
                if resp.status != 200:
                    return
                carries = {"stdout": "", "stderr": ""}
                for stream_name, chunk in _iter_docker_stream_frames(resp):
                    if stop_event.is_set():
                        break
                    text = carries[stream_name] + chunk
                    lines = text.splitlines(keepends=False)
                    if text.endswith(("\n", "\r")):
                        carries[stream_name] = ""
                    else:
                        carries[stream_name] = lines.pop() if lines else text
                    for ln in lines:
                        _dispatch(stream_name, ln)
                for stream_name, tail in carries.items():
                    if tail.strip() and not stop_event.is_set():
                        _dispatch(stream_name, tail)
            except OSError:
                return
            except Exception:
                return
            finally:
                if conn is not None:
                    try:
                        conn.close()
                    except OSError:
                        pass
                conn_holder[0] = None

        thread = threading.Thread(
            target=_reader,
            name=f"docker-logs-{cid[:8]}",
            daemon=True,
        )
        thread.start()
        return stop_event, thread, conn_holder

    def _build_container_body(
        self,
        project_id: str,
        start_cmd: str,
        mounts: list[dict],
        workdir: str,
    ) -> dict:
        env_map = build_safe_env({"PORT": str(self.internal_port), "HOST": "0.0.0.0"})
        env_list = [f"{k}={v}" for k, v in env_map.items()]
        host_config: dict = {
            "Mounts": mounts,
            "Memory": self.memory_bytes,
            "NanoCpus": self.nano_cpus,
            "PidsLimit": self.pids_limit,
            "CapDrop": ["ALL"],
            "SecurityOpt": ["no-new-privileges:true"],
            "ReadonlyRootfs": True,
            "Tmpfs": {"/tmp": "rw,nosuid,size=128m"},
            "AutoRemove": False,
        }
        if self.network:
            host_config["NetworkMode"] = self.network
        else:
            host_config["PortBindings"] = {f"{self.internal_port}/tcp": [{"HostIp": "127.0.0.1", "HostPort": ""}]}

        return {
            "Image": self.image,
            "WorkingDir": workdir,
            "Cmd": ["sh", "-lc", start_cmd],
            "Env": env_list,
            "ExposedPorts": {f"{self.internal_port}/tcp": {}},
            "Labels": {"atoms.sandbox": "true", "atoms.project_id": project_id},
            "HostConfig": host_config,
        }

    async def start(
        self,
        project_id: str,
        workspace: Path,
        *,
        command_override: str | None,
        on_log: LogCallback,
    ) -> RunningHandle:
        workspace.mkdir(parents=True, exist_ok=True)
        cname = self._container_name(project_id)
        spec = detect_runtime_spec(workspace, port=self.internal_port, bind_host="0.0.0.0")
        start_cmd = (command_override or "").strip() or spec.start_command
        use_subpath = bool(self.data_volume and self.volume_subpath)
        mounts, workdir = self._build_mounts(project_id, workspace, use_subpath=use_subpath)

        # 清理同名残留容器（不碰工作区卷文件）
        await asyncio.to_thread(self.client.request, "DELETE", f"/containers/{cname}?force=true")

        body = self._build_container_body(project_id, start_cmd, mounts, workdir)
        await on_log("system", f"[docker] 创建兄弟容器 {cname}（镜像 {self.image}）")
        status, raw = await asyncio.to_thread(
            self.client.request, "POST", f"/containers/create?name={urllib.parse.quote(cname)}", body=body
        )
        if status in (400, 500) and use_subpath:
            # 兼容较老的 Docker Engine（< 26.0 不支持 VolumeOptions.Subpath）
            await on_log("system", "[docker] 当前 Docker 引擎不支持命名卷 Subpath 挂载，自动回退共享卷挂载模式")
            mounts, workdir = self._build_mounts(project_id, workspace, use_subpath=False)
            body = self._build_container_body(project_id, start_cmd, mounts, workdir)
            status, raw = await asyncio.to_thread(
                self.client.request, "POST", f"/containers/create?name={urllib.parse.quote(cname)}", body=body
            )
        if status not in (200, 201):
            raise RuntimeError(f"创建沙箱容器失败（HTTP {status}）：{raw.decode('utf-8', errors='replace')[:240]}")
        cid = str(json.loads(raw.decode("utf-8")).get("Id") or cname)[:12]

        start_status, start_raw = await asyncio.to_thread(
            self.client.request, "POST", f"/containers/{cid}/start"
        )
        if start_status not in (200, 204, 304):
            await asyncio.to_thread(self.client.request, "DELETE", f"/containers/{cid}?force=true")
            raise RuntimeError(f"启动沙箱容器失败（HTTP {start_status}）：{start_raw.decode('utf-8', errors='replace')[:240]}")

        proxy_host = cname
        proxy_port = self.internal_port
        if not self.network:
            # 无自定义桥接网络时读取宿主随机映射端口
            insp_status, insp_raw = await asyncio.to_thread(self.client.request, "GET", f"/containers/{cid}/json")
            if insp_status == 200:
                insp = json.loads(insp_raw.decode("utf-8"))
                ports = (insp.get("NetworkSettings") or {}).get("Ports") or {}
                bindings = ports.get(f"{self.internal_port}/tcp") or []
                if bindings and bindings[0].get("HostPort"):
                    proxy_host = "127.0.0.1"
                    proxy_port = int(bindings[0]["HostPort"])

        loop = asyncio.get_running_loop()
        stop_ev, log_thread, conn_holder = self._start_log_stream(cid, workspace, on_log, loop)
        await on_log("system", f"[docker] 容器 {cid} 已启动，服务入口 {proxy_host}:{proxy_port}")
        handle = RunningHandle(
            project_id=project_id,
            driver="docker",
            runtime_kind=spec.kind,
            start_command=start_cmd,
            proxy_host=proxy_host,
            proxy_port=proxy_port,
            workdir=workdir,
            container_id=cid,
            log_stop_event=stop_ev,
            log_thread=log_thread,
            log_conn=conn_holder[0],
        )
        # 保留对最新连接容器的引用，供 stop() 立即中断阻塞读取
        handle._log_conn_holder = conn_holder  # type: ignore[attr-defined]
        return handle

    async def is_handle_alive(self, handle: RunningHandle) -> bool:
        if not handle.container_id:
            return False
        try:
            status, raw = await asyncio.to_thread(
                self.client.request,
                "GET",
                f"/containers/{handle.container_id}/json",
                timeout=3.0,
            )
        except OSError:
            # 短暂网络抖动不误杀运行中沙箱
            return True
        if status == 404:
            return False
        if status != 200:
            return True
        try:
            info = json.loads(raw.decode("utf-8", errors="replace"))
        except ValueError:
            return True
        state = info.get("State") or {}
        return bool(state.get("Running"))

    async def cleanup_orphans(self) -> list[str]:
        """清理主服务重启后遗留的带 atoms.sandbox=true 标签的孤儿容器（不触碰工作区卷文件）。"""
        filters = urllib.parse.quote(json.dumps({"label": ["atoms.sandbox=true"]}))
        try:
            status, raw = await asyncio.to_thread(
                self.client.request,
                "GET",
                f"/containers/json?all=true&filters={filters}",
                timeout=5.0,
            )
        except OSError:
            return []
        if status != 200:
            return []
        try:
            containers = json.loads(raw.decode("utf-8", errors="replace"))
        except ValueError:
            return []
        if not isinstance(containers, list):
            return []
        cleaned: list[str] = []
        for item in containers:
            if not isinstance(item, dict):
                continue
            cid = str(item.get("Id") or "")[:12]
            if not cid:
                continue
            names = item.get("Names") or []
            label = str(names[0]).lstrip("/") if names else cid
            try:
                await asyncio.to_thread(
                    self.client.request, "POST", f"/containers/{cid}/stop?t=2", timeout=5.0
                )
            except OSError:
                pass
            try:
                await asyncio.to_thread(
                    self.client.request, "DELETE", f"/containers/{cid}?force=true", timeout=5.0
                )
                cleaned.append(label)
            except OSError:
                pass
        return cleaned

    async def exec_command(
        self,
        handle: RunningHandle | None,
        project_id: str,
        workspace: Path,
        command: str,
        *,
        timeout_sec: int,
        on_log: LogCallback,
    ) -> ExecOutcome:
        if handle is None or not handle.container_id:
            raise RuntimeError("Docker 沙箱实例未启动")
        ok, reason = validate_sandbox_command(command, strict_subprocess=False)
        if not ok:
            raise ValueError(reason)

        started = time.monotonic()
        workdir = handle.workdir or self._build_mounts(project_id, workspace)[1]
        exec_body = {
            "AttachStdout": True,
            "AttachStderr": True,
            "Tty": False,
            "WorkingDir": workdir,
            "Cmd": ["sh", "-lc", command],
        }
        status, raw = await asyncio.to_thread(
            self.client.request, "POST", f"/containers/{handle.container_id}/exec", body=exec_body
        )
        if status not in (200, 201):
            raise RuntimeError(f"创建容器 exec 失败（HTTP {status}）")
        exec_id = str(json.loads(raw.decode("utf-8")).get("Id") or "")
        timed_out = False
        try:
            _, out_bytes = await asyncio.wait_for(
                asyncio.to_thread(
                    self.client.request,
                    "POST",
                    f"/exec/{exec_id}/start",
                    body={"Detach": False, "Tty": False},
                    timeout=float(timeout_sec) + 2.0,
                ),
                timeout=float(timeout_sec),
            )
            raw_out, raw_err = _demux_docker_stream(out_bytes)
        except asyncio.TimeoutError:
            timed_out = True
            raw_out, raw_err = "", f"命令执行超时（>{timeout_sec}s）"

        exit_code = 124 if timed_out else 0
        if not timed_out:
            insp_status, insp_raw = await asyncio.to_thread(self.client.request, "GET", f"/exec/{exec_id}/json")
            if insp_status == 200:
                code = json.loads(insp_raw.decode("utf-8")).get("ExitCode")
                if isinstance(code, int):
                    exit_code = code

        stdout, out_trunc = scrub_output(raw_out, workspace=workspace, data_dir=self.data_dir)
        stderr, err_trunc = scrub_output(raw_err, workspace=workspace, data_dir=self.data_dir)
        for ln in stdout.splitlines():
            await on_log("stdout", ln)
        for ln in stderr.splitlines():
            await on_log("stderr", ln)

        return ExecOutcome(
            exit_code=exit_code,
            stdout=stdout,
            stderr=stderr,
            duration_ms=int((time.monotonic() - started) * 1000),
            timed_out=timed_out,
            truncated=out_trunc or err_trunc,
        )

    async def stop(self, handle: RunningHandle) -> None:
        if handle.log_stop_event is not None:
            handle.log_stop_event.set()
        holder = getattr(handle, "_log_conn_holder", None)
        conn = holder[0] if isinstance(holder, list) and holder else handle.log_conn
        if conn is not None:
            try:
                conn.close()
            except OSError:
                pass
        if not handle.container_id:
            return
        try:
            await asyncio.to_thread(self.client.request, "POST", f"/containers/{handle.container_id}/stop?t=3")
        except OSError:
            pass
        try:
            await asyncio.to_thread(self.client.request, "DELETE", f"/containers/{handle.container_id}?force=true")
        except OSError:
            pass


# ---- 受限子进程降级驱动（无 Docker 环境自动激活） ----


def _kill_process_group(proc: asyncio.subprocess.Process) -> None:
    if proc.returncode is not None:
        return
    try:
        pgid = os.getpgid(proc.pid)
        os.killpg(pgid, signal.SIGTERM)
    except OSError:
        try:
            proc.terminate()
        except OSError:
            pass


def _force_kill_process_group(proc: asyncio.subprocess.Process) -> None:
    if proc.returncode is not None:
        return
    try:
        pgid = os.getpgid(proc.pid)
        os.killpg(pgid, signal.SIGKILL)
    except OSError:
        try:
            proc.kill()
        except OSError:
            pass


class SubprocessSandboxDriver:
    """受限子进程沙箱驱动：白名单 env + 工作区 cwd 锁定 + 独立进程组 + 本地回环随机端口。"""

    name: DriverName = "subprocess"

    def __init__(self, *, data_dir: Path) -> None:
        self.data_dir = data_dir.resolve()

    async def is_available(self) -> bool:
        return True

    async def _pump_stream(
        self,
        stream: asyncio.StreamReader | None,
        stream_name: str,
        workspace: Path,
        on_log: LogCallback,
    ) -> None:
        if stream is None:
            return
        try:
            while True:
                line = await stream.readline()
                if not line:
                    break
                text = line.decode("utf-8", errors="replace").rstrip("\r\n")
                cleaned, _ = scrub_output(text, workspace=workspace, data_dir=self.data_dir)
                if cleaned:
                    await on_log(stream_name, cleaned)
        except asyncio.CancelledError:
            raise
        except Exception:
            return

    async def start(
        self,
        project_id: str,
        workspace: Path,
        *,
        command_override: str | None,
        on_log: LogCallback,
    ) -> RunningHandle:
        workspace.mkdir(parents=True, exist_ok=True)
        port = _pick_free_port()
        spec = detect_runtime_spec(workspace, port=port, bind_host="127.0.0.1")
        start_cmd = (command_override or "").strip() or spec.start_command
        ok, reason = validate_sandbox_command(start_cmd, strict_subprocess=True)
        if not ok:
            raise ValueError(reason)

        env = build_safe_env({"PORT": str(port), "HOST": "127.0.0.1"})
        await on_log("system", f"[subprocess] 启动隔离预览服务（端口 {port}）：{start_cmd}")
        proc = await asyncio.create_subprocess_exec(
            "/bin/sh",
            "-c",
            start_cmd,
            cwd=str(workspace.resolve()),
            env=env,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
            start_new_session=True,
        )
        tasks = [
            asyncio.create_task(self._pump_stream(proc.stdout, "stdout", workspace, on_log)),
            asyncio.create_task(self._pump_stream(proc.stderr, "stderr", workspace, on_log)),
        ]
        return RunningHandle(
            project_id=project_id,
            driver="subprocess",
            runtime_kind=spec.kind,
            start_command=start_cmd,
            proxy_host="127.0.0.1",
            proxy_port=port,
            pid=proc.pid,
            process=proc,
            reader_tasks=tasks,
        )

    async def exec_command(
        self,
        handle: RunningHandle | None,
        project_id: str,
        workspace: Path,
        command: str,
        *,
        timeout_sec: int,
        on_log: LogCallback,
    ) -> ExecOutcome:
        ok, reason = validate_sandbox_command(command, strict_subprocess=True)
        if not ok:
            raise ValueError(reason)
        workspace.mkdir(parents=True, exist_ok=True)

        started = time.monotonic()
        extra = {}
        if handle is not None:
            extra["PORT"] = str(handle.proxy_port)
        env = build_safe_env(extra)
        proc = await asyncio.create_subprocess_exec(
            "/bin/sh",
            "-c",
            command,
            cwd=str(workspace.resolve()),
            env=env,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
            start_new_session=True,
        )

        stdout_lines: list[str] = []
        stderr_lines: list[str] = []

        async def _collect(reader: asyncio.StreamReader | None, bucket: list[str], stream_name: str) -> None:
            if reader is None:
                return
            while True:
                line = await reader.readline()
                if not line:
                    break
                text = line.decode("utf-8", errors="replace").rstrip("\r\n")
                cleaned, _ = scrub_output(text, workspace=workspace, data_dir=self.data_dir)
                bucket.append(cleaned)
                await on_log(stream_name, cleaned)

        timed_out = False
        pump_out = asyncio.create_task(_collect(proc.stdout, stdout_lines, "stdout"))
        pump_err = asyncio.create_task(_collect(proc.stderr, stderr_lines, "stderr"))
        try:
            await asyncio.wait_for(proc.wait(), timeout=float(timeout_sec))
        except asyncio.TimeoutError:
            timed_out = True
            _kill_process_group(proc)
            await asyncio.sleep(0.3)
            _force_kill_process_group(proc)
            try:
                await asyncio.wait_for(proc.wait(), timeout=1.5)
            except asyncio.TimeoutError:
                pass
        finally:
            await asyncio.gather(pump_out, pump_err, return_exceptions=True)

        raw_out = "\n".join(stdout_lines)
        raw_err = "\n".join(stderr_lines)
        if timed_out:
            raw_err = (raw_err + "\n" if raw_err else "") + f"命令执行超时（>{timeout_sec}s）"
        stdout, out_trunc = scrub_output(raw_out, workspace=workspace, data_dir=self.data_dir)
        stderr, err_trunc = scrub_output(raw_err, workspace=workspace, data_dir=self.data_dir)
        exit_code = 124 if timed_out else int(proc.returncode if proc.returncode is not None else -1)

        return ExecOutcome(
            exit_code=exit_code,
            stdout=stdout,
            stderr=stderr,
            duration_ms=int((time.monotonic() - started) * 1000),
            timed_out=timed_out,
            truncated=out_trunc or err_trunc,
        )

    async def is_handle_alive(self, handle: RunningHandle) -> bool:
        proc = handle.process
        return proc is not None and proc.returncode is None

    async def stop(self, handle: RunningHandle) -> None:
        proc = handle.process
        if proc is not None and proc.returncode is None:
            _kill_process_group(proc)
            try:
                await asyncio.wait_for(proc.wait(), timeout=2.5)
            except asyncio.TimeoutError:
                _force_kill_process_group(proc)
                try:
                    await asyncio.wait_for(proc.wait(), timeout=1.5)
                except asyncio.TimeoutError:
                    pass
        if handle.reader_tasks:
            for t in handle.reader_tasks:
                t.cancel()
            await asyncio.gather(*handle.reader_tasks, return_exceptions=True)
