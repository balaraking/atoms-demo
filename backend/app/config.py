"""全局配置：环境变量读取与数据目录管理。

凭证纪律（设计文档 §3/§14）：ANTHROPIC_AUTH_TOKEN / ANTHROPIC_BASE_URL
只存在于环境变量与 gitignore 的 backend/.env，绝不落库、绝不进事件流。
"""

from __future__ import annotations

import os
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path

_DEFAULT_DATA_DIR = "./data"
_REPO_ROOT = Path(__file__).resolve().parent.parent.parent
# 未显式配置时的候选：仓库内构建产物（本地运行）→ 容器内固定路径（Docker）
_STATIC_CANDIDATES = (_REPO_ROOT / "frontend" / "dist", Path("/app/static"))


@dataclass(frozen=True)
class Settings:
    anthropic_auth_token: str = ""
    anthropic_base_url: str = ""
    models: tuple[str, ...] = ()
    max_turns: int = 50
    daily_token_budget: int = 20_000_000
    data_dir: Path = Path(_DEFAULT_DATA_DIR)
    semaphore: int = 2
    # 推理深度与思考模式：budget（默认小预算）/ disabled（彻底关闭思考，适合忽略预算的网关）/ adaptive
    effort: str = "low"
    thinking_mode: str = "budget"
    max_thinking_tokens: int = 1024
    # 前端构建产物目录；None = 不托管（开发期由 Vite dev server 提供页面）
    static_dir: Path | None = None
    # 安全与资源上限
    allow_private_gateway_probe: bool = False
    trust_proxy_headers: bool = False
    rate_limit_rpm: int = 120
    max_file_bytes: int = 512 * 1024
    max_snapshots_per_project: int = 30
    # 独立执行沙箱（auto = 优先 Docker 兄弟容器，不可用时自动降级受限子进程）
    sandbox_mode: str = "auto"
    sandbox_docker_host: str = ""
    sandbox_image: str = "node:22-alpine"
    sandbox_network: str = ""
    sandbox_data_volume: str = ""
    sandbox_volume_subpath: bool = True
    sandbox_host_data_dir: str = ""
    sandbox_idle_timeout_sec: int = 600
    sandbox_max_concurrent: int = 4
    sandbox_exec_timeout_sec: int = 30
    sandbox_memory_mb: int = 512
    sandbox_cpus: float = 1.0
    sandbox_pids_limit: int = 128
    sandbox_agent_tool: bool = True

    @property
    def workspaces_dir(self) -> Path:
        return self.data_dir / "workspaces"

    @property
    def snapshots_dir(self) -> Path:
        return self.data_dir / "snapshots"

    @property
    def claude_config_dir(self) -> Path:
        return self.data_dir / "claude-config"

    def workspace_of(self, project_id: str) -> Path:
        return self.workspaces_dir / project_id

    def snapshots_of(self, project_id: str) -> Path:
        return self.snapshots_dir / project_id

    def ensure_dirs(self) -> None:
        """启动/Spike 前调用：建好全部数据目录。"""
        for d in (
            self.data_dir,
            self.workspaces_dir,
            self.snapshots_dir,
            self.claude_config_dir,
        ):
            d.mkdir(parents=True, exist_ok=True)


def load_env_file(path: Path | None = None) -> None:
    """把 backend/.env 与仓库根 .env 的 KEY=VALUE 注入环境（已存在的变量不覆盖）。

    不引入 python-dotenv：格式刻意简单，注释与空行忽略。
    """
    candidates = (
        (path,)
        if path is not None
        else (Path(__file__).resolve().parent.parent / ".env", _REPO_ROOT / ".env")
    )
    for env_path in candidates:
        if not env_path.exists():
            continue
        for line in env_path.read_text(encoding="utf-8").splitlines():
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, value = line.split("=", 1)
            os.environ.setdefault(key.strip(), value.strip().strip('"').strip("'"))


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    load_env_file()
    return Settings(
        anthropic_auth_token=os.environ.get("ANTHROPIC_AUTH_TOKEN", ""),
        anthropic_base_url=os.environ.get("ANTHROPIC_BASE_URL", ""),
        models=tuple(
            m.strip() for m in os.environ.get("ATOMS_MODELS", "").split(",") if m.strip()
        ),
        max_turns=int(os.environ.get("ATOMS_MAX_TURNS", "50")),
        # 默认 2000 万计费当量 tokens ≈ 十几轮中等规模构建（实测一轮贪吃蛇 ≈ 115 万当量）
        daily_token_budget=int(os.environ.get("ATOMS_DAILY_TOKEN_BUDGET", "20000000")),
        # 必须绝对路径：CLI 子进程的 cwd 是 workspace，相对路径会被解析进工作区内部
        data_dir=Path(os.environ.get("ATOMS_DATA_DIR", _DEFAULT_DATA_DIR)).resolve(),
        semaphore=int(os.environ.get("ATOMS_SEMAPHORE", "2")),
        effort=os.environ.get("ATOMS_EFFORT", "low").strip() or "low",
        thinking_mode=_resolve_thinking_mode(os.environ.get("ATOMS_THINKING_MODE", "budget")),
        max_thinking_tokens=max(0, int(os.environ.get("ATOMS_MAX_THINKING_TOKENS", "1024"))),
        static_dir=_resolve_static_dir(os.environ.get("ATOMS_STATIC_DIR", "")),
        allow_private_gateway_probe=os.environ.get("ATOMS_ALLOW_PRIVATE_GATEWAY_PROBE", "").strip().lower()
        in ("1", "true", "yes", "on"),
        trust_proxy_headers=os.environ.get("ATOMS_TRUST_PROXY_HEADERS", "").strip().lower()
        in ("1", "true", "yes", "on"),
        rate_limit_rpm=max(0, int(os.environ.get("ATOMS_RATE_LIMIT_RPM", "120"))),
        max_file_bytes=max(1024, int(os.environ.get("ATOMS_MAX_FILE_BYTES", str(512 * 1024)))),
        max_snapshots_per_project=max(1, int(os.environ.get("ATOMS_MAX_SNAPSHOTS", "30"))),
        sandbox_mode=os.environ.get("ATOMS_SANDBOX_MODE", "auto").strip().lower() or "auto",
        sandbox_docker_host=os.environ.get("ATOMS_SANDBOX_DOCKER_HOST", "").strip(),
        sandbox_image=os.environ.get("ATOMS_SANDBOX_IMAGE", "node:22-alpine").strip() or "node:22-alpine",
        sandbox_network=os.environ.get("ATOMS_SANDBOX_NETWORK", "").strip(),
        sandbox_data_volume=os.environ.get("ATOMS_SANDBOX_DATA_VOLUME", "").strip(),
        sandbox_volume_subpath=os.environ.get("ATOMS_SANDBOX_VOLUME_SUBPATH", "1").strip().lower()
        not in ("0", "false", "no", "off"),
        sandbox_host_data_dir=os.environ.get("ATOMS_SANDBOX_HOST_DATA_DIR", "").strip(),
        sandbox_idle_timeout_sec=max(60, int(os.environ.get("ATOMS_SANDBOX_IDLE_TIMEOUT_SEC", "600"))),
        sandbox_max_concurrent=max(1, int(os.environ.get("ATOMS_SANDBOX_MAX_CONCURRENT", "4"))),
        sandbox_exec_timeout_sec=max(5, int(os.environ.get("ATOMS_SANDBOX_EXEC_TIMEOUT_SEC", "30"))),
        sandbox_memory_mb=max(128, int(os.environ.get("ATOMS_SANDBOX_MEMORY_MB", "512"))),
        sandbox_cpus=max(0.25, float(os.environ.get("ATOMS_SANDBOX_CPUS", "1.0"))),
        sandbox_pids_limit=max(32, int(os.environ.get("ATOMS_SANDBOX_PIDS_LIMIT", "128"))),
        sandbox_agent_tool=os.environ.get("ATOMS_SANDBOX_AGENT_TOOL", "1").strip().lower()
        not in ("0", "false", "no", "off"),
    )


def _resolve_thinking_mode(configured: str) -> str:
    mode = (configured or "").strip().lower()
    if mode in ("disabled", "off", "none", "0", "false"):
        return "disabled"
    if mode == "adaptive":
        return "adaptive"
    return "budget"


def _resolve_static_dir(configured: str) -> Path | None:
    if configured.strip():
        return Path(configured.strip()).resolve()
    for candidate in _STATIC_CANDIDATES:
        if candidate.is_dir():
            return candidate
    return None
