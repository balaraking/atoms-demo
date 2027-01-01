"""沙箱安全策略与运行时探测（纯逻辑，便于单元测试锁定）。"""

from __future__ import annotations

import hashlib
import json
import os
import re
import shlex
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Literal

RuntimeKind = Literal["static", "node", "python", "custom"]

# 严禁进入沙箱的任何宿主机敏感变量前缀/关键词
_SENSITIVE_ENV_TOKENS = (
    "ANTHROPIC",
    "OPENAI",
    "GEMINI",
    "GOOGLE_API",
    "AWS_",
    "AZURE_",
    "GCP_",
    "GITHUB_TOKEN",
    "GH_TOKEN",
    "SECRET",
    "PASSWORD",
    "PASSWD",
    "TOKEN",
    "API_KEY",
    "PRIVATE_KEY",
    "DATABASE_URL",
    "COOKIE",
    "AUTH",
)

# 仅透传最小必需环境变量白名单
_SAFE_ENV_KEYS = (
    "PATH",
    "LANG",
    "LC_ALL",
    "TZ",
    "TERM",
)

_MAX_COMMAND_LEN = 2000
_MAX_OUTPUT_CHARS = 32_000

# 受限子进程降级模式下拦截明显越权或破坏宿主机的命令模式
_BLOCKED_COMMAND_PATTERNS: tuple[tuple[re.Pattern[str], str], ...] = (
    (re.compile(r"(?:^|[\s;|&`$(])(?:sudo|su|doas|chroot|nsenter|unshare|mount|umount)\b"), "禁止提权或命名空间逃逸命令"),
    (re.compile(r"(?:^|[\s;|&`$(])(?:docker|podman|kubectl|crictl|systemctl|service|shutdown|reboot|halt|poweroff)\b"), "禁止操作宿主机容器或系统服务"),
    (re.compile(r"(?:^|[\s;|&`$(])(?:kill|pkill|killall)\b|\bos\.kill\s*\("), "受限沙箱禁止手动 kill/pkill 结束进程（易误杀自身或宿主）；重启服务请交由平台自动重启"),
    (re.compile(r"/proc/(?:self|\d+|1)/|['\"]\/proc['\"]|listdir\s*\([^)]*proc|glob\s*\([^)]*proc"), "受限沙箱禁止读取或遍历 /proc 进程信息；重启服务请交由平台自动重启"),
    (re.compile(r"/etc/(?:shadow|gshadow|sudoers|passwd)"), "禁止读取系统敏感认证文件"),
    (re.compile(r"/var/run/docker\.sock"), "禁止访问宿主机 Docker Socket"),
    (re.compile(r"rm\s+-[a-zA-Z]*r[a-zA-Z]*f[a-zA-Z]*\s+/(?:\s|$|\*)"), "禁止根目录破坏性删除"),
    (re.compile(r":\(\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;"), "禁止 Fork 炸弹"),
    (re.compile(r"(?:^|[\s'\"=])(?:\.\./)+(?:\.\.|etc|proc|sys|root|home|var|usr|app|data)"), "禁止越界访问工作区外部路径"),
)


@dataclass(frozen=True)
class QuickCommand:
    label: str
    command: str


@dataclass(frozen=True)
class RuntimeSpec:
    kind: RuntimeKind
    start_command: str
    internal_port: int
    quick_commands: tuple[QuickCommand, ...] = field(default_factory=tuple)


def build_safe_env(
    extra: dict[str, str] | None = None,
    *,
    source_env: dict[str, str] | None = None,
) -> dict[str, str]:
    """构造最小白名单环境变量，彻底剥离宿主机密钥与模型凭证。"""
    src = source_env if source_env is not None else dict(os.environ)
    env: dict[str, str] = {
        "PATH": src.get("PATH") or "/usr/local/bin:/usr/bin:/bin",
        "HOME": "/tmp",
        "TMPDIR": "/tmp",
        "LANG": "C.UTF-8",
        "LC_ALL": "C.UTF-8",
        "TERM": "xterm-256color",
        "PYTHONUNBUFFERED": "1",
        "PYTHONDONTWRITEBYTECODE": "1",
        "NODE_ENV": "development",
        "ATOMS_SANDBOX": "1",
    }
    for key in _SAFE_ENV_KEYS:
        val = src.get(key)
        if val and key not in env:
            env[key] = val
    if extra:
        for k, v in extra.items():
            upper = k.upper()
            if any(tok in upper for tok in _SENSITIVE_ENV_TOKENS):
                continue
            env[str(k)] = str(v)
    return env


def validate_sandbox_command(command: str, *, strict_subprocess: bool = True) -> tuple[bool, str]:
    """校验沙箱命令合法性；返回 (是否允许, 拒绝原因)。"""
    raw = (command or "").strip()
    if not raw:
        return False, "命令不能为空"
    if len(raw) > _MAX_COMMAND_LEN:
        return False, f"命令长度超过上限（{_MAX_COMMAND_LEN} 字符）"
    if "\x00" in raw:
        return False, "命令包含非法空字符"

    if strict_subprocess:
        for pattern, reason in _BLOCKED_COMMAND_PATTERNS:
            if pattern.search(raw):
                return False, reason
        # 检查 token 级显式工作区越界绝对路径（允许 /tmp 与常见二进制路径）
        try:
            tokens = shlex.split(raw)
        except ValueError:
            tokens = raw.split()
        for tok in tokens:
            if tok.startswith("/") and not tok.startswith(("/tmp/", "/tmp", "/dev/null", "/usr/bin/", "/usr/local/bin/", "/bin/")):
                if any(tok.startswith(prefix) for prefix in ("/etc/", "/proc/", "/sys/", "/root/", "/home/", "/var/", "/data/")):
                    return False, f"受限沙箱禁止访问路径：{tok}"

    return True, ""


def compute_node_deps_hash(pkg: dict[str, Any]) -> str:
    """对 package.json 中的依赖字段生成短哈希；修改脚本/名称不触发重装，增改依赖必触发重装。"""
    payload = {
        key: pkg.get(key)
        for key in ("dependencies", "devDependencies", "optionalDependencies", "peerDependencies")
        if isinstance(pkg.get(key), dict) and pkg.get(key)
    }
    canonical = json.dumps(payload, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()[:12]


def compute_python_reqs_hash(reqs_text: str) -> str:
    """对 requirements.txt 的有效依赖行生成短哈希（忽略空行与注释）。"""
    lines = [
        ln.strip()
        for ln in (reqs_text or "").splitlines()
        if ln.strip() and not ln.strip().startswith("#")
    ]
    canonical = "\n".join(lines)
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()[:12]


def _node_install_prefix(pkg: dict[str, Any]) -> str:
    has_deps = isinstance(pkg, dict) and bool(pkg.get("dependencies") or pkg.get("devDependencies"))
    if not has_deps:
        return ""
    dep_hash = compute_node_deps_hash(pkg)
    return (
        f"([ -d node_modules ] && [ \"$(cat node_modules/.atoms-deps-hash 2>/dev/null)\" = \"{dep_hash}\" ]"
        f" || (npm install --no-audit --no-fund && mkdir -p node_modules && printf '%s' '{dep_hash}' > node_modules/.atoms-deps-hash)) && "
    )


def _python_install_prefix(req_file: str, reqs_text: str) -> str:
    dep_hash = compute_python_reqs_hash(reqs_text)
    return (
        f"([ -d .pylibs ] && [ \"$(cat .pylibs/.atoms-deps-hash 2>/dev/null)\" = \"{dep_hash}\" ]"
        f" || (python3 -m pip install --no-cache-dir --target ./.pylibs -r {req_file}"
        f" && mkdir -p .pylibs && printf '%s' '{dep_hash}' > .pylibs/.atoms-deps-hash)) && "
    )


def detect_runtime_spec(workspace: Path, *, port: int = 4173, bind_host: str = "127.0.0.1") -> RuntimeSpec:
    """根据项目工作区文件自动识别运行时形态与默认启动命令（含按依赖哈希自动安装/更新依赖）。"""
    pkg_json = workspace / "package.json"
    if pkg_json.is_file():
        try:
            pkg = json.loads(pkg_json.read_text(encoding="utf-8", errors="replace"))
        except ValueError:
            pkg = {}
        scripts = pkg.get("scripts") if isinstance(pkg, dict) else {}
        install_prefix = _node_install_prefix(pkg) if isinstance(pkg, dict) else ""
        if isinstance(scripts, dict):
            if "dev" in scripts:
                dev_script = str(scripts.get("dev") or "")
                is_bundler = any(tok in dev_script.lower() for tok in ("vite", "next", "nuxt", "astro", "svelte-kit"))
                dev_args = f" -- --host {bind_host} --port {port}" if is_bundler else ""
                cmd = f"{install_prefix}PORT={port} HOST={bind_host} npm run dev{dev_args}"
                quick = [
                    QuickCommand("查看文件", "ls -la"),
                    QuickCommand("安装依赖", "npm install --no-audit --no-fund"),
                    QuickCommand("执行构建", "npm run build") if "build" in scripts else QuickCommand("Node 版本", "node -v"),
                    QuickCommand("运行测试", "npm test") if "test" in scripts else QuickCommand("查看依赖", "cat package.json"),
                ]
                return RuntimeSpec(kind="node", start_command=cmd, internal_port=port, quick_commands=tuple(quick))
            if "start" in scripts:
                cmd = f"{install_prefix}PORT={port} HOST={bind_host} npm start"
                quick = [
                    QuickCommand("查看文件", "ls -la"),
                    QuickCommand("安装依赖", "npm install --no-audit --no-fund"),
                    QuickCommand("运行测试", "npm test") if "test" in scripts else QuickCommand("Node 版本", "node -v"),
                ]
                return RuntimeSpec(kind="node", start_command=cmd, internal_port=port, quick_commands=tuple(quick))

    backend_pkg = workspace / "backend" / "package.json"
    if backend_pkg.is_file():
        try:
            bpkg = json.loads(backend_pkg.read_text(encoding="utf-8", errors="replace"))
        except ValueError:
            bpkg = {}
        bscripts = bpkg.get("scripts") if isinstance(bpkg, dict) else {}
        binstall = _node_install_prefix(bpkg) if isinstance(bpkg, dict) else ""
        if isinstance(bscripts, dict):
            if "start" in bscripts:
                cmd = f"cd backend && {binstall}PORT={port} HOST={bind_host} npm start"
                return RuntimeSpec(
                    kind="node",
                    start_command=cmd,
                    internal_port=port,
                    quick_commands=(
                        QuickCommand("查看文件", "ls -la backend frontend"),
                        QuickCommand("安装后端依赖", "cd backend && npm install --no-audit --no-fund"),
                    ),
                )
            if "dev" in bscripts:
                cmd = f"cd backend && {binstall}PORT={port} HOST={bind_host} npm run dev"
                return RuntimeSpec(
                    kind="node",
                    start_command=cmd,
                    internal_port=port,
                    quick_commands=(
                        QuickCommand("查看文件", "ls -la backend frontend"),
                        QuickCommand("安装后端依赖", "cd backend && npm install --no-audit --no-fund"),
                    ),
                )

    for node_entry in ("server.mjs", "server.js", "app.mjs", "app.js", "backend/server.mjs", "backend/server.js"):
        if (workspace / node_entry).is_file():
            return RuntimeSpec(
                kind="node",
                start_command=f"PORT={port} HOST={bind_host} node {node_entry}",
                internal_port=port,
                quick_commands=(
                    QuickCommand("查看文件", "ls -la"),
                    QuickCommand("语法检查", f"node --check {node_entry}"),
                    QuickCommand("Node 版本", "node -v"),
                ),
            )

    req_file = next(
        (candidate for candidate in ("requirements.txt", "backend/requirements.txt") if (workspace / candidate).is_file()),
        None,
    )
    for py_entry in ("server.py", "app.py", "main.py", "backend/server.py", "backend/app.py", "backend/main.py"):
        if (workspace / py_entry).is_file():
            if req_file:
                try:
                    reqs_text = (workspace / req_file).read_text(encoding="utf-8", errors="replace")
                except OSError:
                    reqs_text = ""
                py_install = _python_install_prefix(req_file, reqs_text)
                start_cmd = f"{py_install}PYTHONPATH=./.pylibs PORT={port} HOST={bind_host} python3 {py_entry}"
                quick = (
                    QuickCommand("查看文件", "ls -la"),
                    QuickCommand("安装依赖", f"python3 -m pip install --no-cache-dir --target ./.pylibs -r {req_file}"),
                    QuickCommand("语法检查", f"python3 -m py_compile {py_entry}"),
                )
            else:
                start_cmd = f"PORT={port} HOST={bind_host} python3 {py_entry}"
                quick = (
                    QuickCommand("查看文件", "ls -la"),
                    QuickCommand("语法检查", f"python3 -m py_compile {py_entry}"),
                    QuickCommand("Python 版本", "python3 --version"),
                )
            return RuntimeSpec(
                kind="python",
                start_command=start_cmd,
                internal_port=port,
                quick_commands=quick,
            )

    # 默认纯静态项目：在隔离沙箱内启动独立静态 HTTP 预览服务
    return RuntimeSpec(
        kind="static",
        start_command=f"python3 -m http.server {port} --bind {bind_host}",
        internal_port=port,
        quick_commands=(
            QuickCommand("查看文件", "ls -la"),
            QuickCommand("检查入口页", "head -n 25 index.html"),
            QuickCommand("环境检测", "pwd && ls -1"),
        ),
    )


def requires_sandbox(workspace: Path) -> bool:
    """判断工作区是否为需要独立沙箱运行的动态/全栈项目（纯静态前端返回 False）。"""
    return detect_runtime_spec(workspace).kind != "static"


def scrub_output(
    text: str,
    *,
    workspace: Path | None = None,
    data_dir: Path | None = None,
    max_chars: int = _MAX_OUTPUT_CHARS,
) -> tuple[str, bool]:
    """抹除宿主机绝对路径并按上限截断输出，返回 (清洗后文本, 是否截断)。"""
    cleaned = text or ""
    ws_prefixes: list[str] = []
    if workspace is not None:
        ws_prefixes.append(str(workspace.resolve()))
        ws_prefixes.append(str(workspace))
    for prefix in sorted({p for p in ws_prefixes if p}, key=len, reverse=True):
        pattern = re.compile(rf"(?<![A-Za-z0-9_.\-/]){re.escape(prefix)}(?=/|$|[\s'\":,;)\]])")
        cleaned = pattern.sub("/workspace", cleaned)

    if data_dir is not None:
        dd_prefixes = sorted({str(data_dir.resolve()), str(data_dir)}, key=len, reverse=True)
        for prefix in dd_prefixes:
            # 避免把 ./data/app.db、GET /data/app.db、/workspace/data/app.db 误改成 /workspace/workspace/app.db
            if not prefix or prefix == "/data":
                continue
            pattern = re.compile(rf"(?<![A-Za-z0-9_.\-/]){re.escape(prefix)}(?=/|$|[\s'\":,;)\]])")
            cleaned = pattern.sub("/data", cleaned)

    if len(cleaned) > max_chars:
        return cleaned[:max_chars] + "\n... (输出已截断)", True
    return cleaned, False
