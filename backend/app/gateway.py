"""模型网关可达性探测。

用途：
- 发起对话前预检——网关配错时 CLI 会按退避重试约 3 分钟才报错，预检把它变成
  即时、明确的提示；
- /api/health 暴露给运维与首页横幅（带 TTL 缓存，不拖慢容器健康检查）。

只做 TCP 连通性探测（3s 超时），不发送凭证、不发模型请求。
"""

from __future__ import annotations

import ipaddress
import socket
import time
import urllib.parse
from typing import Callable

from .config import get_settings

PROBE_TIMEOUT_SECONDS = 3.0
STATUS_TTL_SECONDS = 30.0
_LOOPBACK_HOSTS = frozenset({"127.0.0.1", "localhost", "::1", "0.0.0.0"})
_ALLOWED_SCHEMES = frozenset({"http", "https"})


def _tcp_connect(address: tuple[str, int], timeout: float) -> None:
    with socket.create_connection(address, timeout=timeout):
        pass


def _is_disallowed_ip(ip: ipaddress.IPv4Address | ipaddress.IPv6Address) -> bool:
    if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped is not None:
        ip = ip.ipv4_mapped
    return (
        ip.is_private
        or ip.is_loopback
        or ip.is_link_local
        or ip.is_multicast
        or ip.is_reserved
        or ip.is_unspecified
    )


def _check_host_ssrf(host: str, port: int, *, resolve: bool) -> str | None:
    """Return an error message if host targets an internal/private address."""
    lowered = host.strip().lower().strip("[]")
    if lowered in _LOOPBACK_HOSTS or lowered == "host.docker.internal" or lowered.endswith(".local"):
        return f"出于安全限制，禁止探测内网或本机地址：{host}"
    try:
        literal_ip = ipaddress.ip_address(lowered)
    except ValueError:
        literal_ip = None
    if literal_ip is not None:
        if _is_disallowed_ip(literal_ip):
            return f"出于安全限制，禁止探测内网或保留地址：{host}"
        return None
    if not resolve:
        return None
    infos = socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)
    for info in infos:
        addr = info[4][0]
        try:
            resolved_ip = ipaddress.ip_address(addr)
        except ValueError:
            continue
        if _is_disallowed_ip(resolved_ip):
            return f"出于安全限制，域名 {host} 解析到内网或保留地址"
    return None


def probe(
    base_url: str | None,
    connect: Callable | None = None,
    *,
    block_private: bool = False,
) -> dict:
    """探测一个网关地址：{configured, reachable, detail}。永不抛异常。"""
    is_real_connect = connect is None
    connect = connect or _tcp_connect
    url = (base_url or "").strip()
    if not url:
        return {"configured": False, "reachable": False, "detail": "未配置模型网关（ANTHROPIC_BASE_URL）"}

    try:
        parsed = urllib.parse.urlsplit(url)
        host, port = parsed.hostname, parsed.port
    except ValueError:
        host, port = None, None
    if not host or parsed.scheme.lower() not in _ALLOWED_SCHEMES:
        return {"configured": True, "reachable": False, "detail": f"网关地址不合法：{url!r}"}
    port = port or (443 if parsed.scheme.lower() == "https" else 80)

    enforce_ssrf = block_private and not get_settings().allow_private_gateway_probe
    target_host = host
    if enforce_ssrf:
        try:
            blocked = _check_host_ssrf(host, port, resolve=is_real_connect)
        except socket.gaierror:
            return {"configured": True, "reachable": False, "detail": f"{host} 域名无法解析"}
        if blocked:
            return {"configured": True, "reachable": False, "detail": blocked}
        if is_real_connect:
            try:
                infos = socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)
                if infos:
                    target_host = infos[0][4][0]
            except socket.gaierror:
                return {"configured": True, "reachable": False, "detail": f"{host} 域名无法解析"}

    try:
        connect((target_host, port), PROBE_TIMEOUT_SECONDS)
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


def status(
    connect: Callable | None = None,
    base_url: str | None = None,
    *,
    block_private: bool | None = None,
) -> dict:
    """当前生效的网关（BYOK 优先），每次实探。

    用户输入 BYOK 地址时默认开启 SSRF 保护（可通过 ATOMS_ALLOW_PRIVATE_GATEWAY_PROBE=1 放开）。
    """
    is_byok = base_url is not None
    effective_block = is_byok if block_private is None else block_private
    return probe(
        base_url if is_byok else get_settings().anthropic_base_url,
        connect,
        block_private=effective_block,
    )


_cache: dict = {"at": 0.0, "value": None}


def cached_status(ttl: float = STATUS_TTL_SECONDS) -> dict:
    """/api/health 用：最多每 ttl 秒探一次，其余时间返回上次结果。"""
    now = time.monotonic()
    if _cache["value"] is None or now - _cache["at"] > ttl:
        _cache["value"] = status()
        _cache["at"] = now
    return dict(_cache["value"])
