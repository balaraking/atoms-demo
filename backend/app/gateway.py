"""模型网关可达性探测。

用途：
- 发起对话前预检——网关配错时 CLI 会按退避重试约 3 分钟才报错，预检把它变成
  即时、明确的提示；
- /api/health 暴露给运维与首页横幅（带 TTL 缓存，不拖慢容器健康检查）。

只做 TCP 连通性探测（3s 超时），不发送凭证、不发模型请求。
"""

from __future__ import annotations

import socket
import time
import urllib.parse
from typing import Callable

from .config import get_settings

PROBE_TIMEOUT_SECONDS = 3.0
STATUS_TTL_SECONDS = 30.0
_LOOPBACK_HOSTS = frozenset({"127.0.0.1", "localhost", "::1", "0.0.0.0"})


def _tcp_connect(address: tuple[str, int], timeout: float) -> None:
    with socket.create_connection(address, timeout=timeout):
        pass


def probe(
    base_url: str | None, connect: Callable | None = None
) -> dict:
    """探测一个网关地址：{configured, reachable, detail}。永不抛异常。"""
    connect = connect or _tcp_connect
    url = (base_url or "").strip()
    if not url:
        return {"configured": False, "reachable": False, "detail": "未配置模型网关（ANTHROPIC_BASE_URL）"}

    try:
        parsed = urllib.parse.urlsplit(url)
        host, port = parsed.hostname, parsed.port
    except ValueError:
        host, port = None, None
    if not host:
        return {"configured": True, "reachable": False, "detail": f"网关地址不合法：{url!r}"}
    port = port or (443 if parsed.scheme == "https" else 80)

    try:
        connect((host, port), PROBE_TIMEOUT_SECONDS)
    except ConnectionRefusedError:
        detail = f"{host}:{port} 拒绝连接"
        if host in _LOOPBACK_HOSTS:
            detail += "（容器里的 127.0.0.1 是容器自己：网关若在宿主机上，请改用 host.docker.internal）"
    except socket.gaierror:
        detail = f"{host} 域名无法解析"
    except (socket.timeout, TimeoutError):
        detail = f"{host}:{port} 连接超时"
    except OSError as exc:
        detail = f"{host}:{port} 无法连接（{type(exc).__name__}）"
    else:
        return {"configured": True, "reachable": True, "detail": f"{host}:{port} 可达"}
    return {"configured": True, "reachable": False, "detail": detail}


def status(connect: Callable | None = None, base_url: str | None = None) -> dict:
    """当前生效的网关（BYOK 优先），每次实探。"""
    return probe(
        base_url if base_url is not None else get_settings().anthropic_base_url,
        connect,
    )


_cache: dict = {"at": 0.0, "value": None}


def cached_status(ttl: float = STATUS_TTL_SECONDS) -> dict:
    """/api/health 用：最多每 ttl 秒探一次，其余时间返回上次结果。"""
    now = time.monotonic()
    if _cache["value"] is None or now - _cache["at"] > ttl:
        _cache["value"] = status()
        _cache["at"] = now
    return dict(_cache["value"])
