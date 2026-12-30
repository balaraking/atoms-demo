"""独立后端执行沙箱包（Docker 兄弟容器 + 受限子进程自动降级）。"""

from .manager import SandboxManager, get_sandbox_manager, reset_sandbox_manager_for_tests
from .policy import build_safe_env, detect_runtime_spec, scrub_output, validate_sandbox_command

__all__ = [
    "SandboxManager",
    "build_safe_env",
    "detect_runtime_spec",
    "get_sandbox_manager",
    "reset_sandbox_manager_for_tests",
    "scrub_output",
    "validate_sandbox_command",
]
