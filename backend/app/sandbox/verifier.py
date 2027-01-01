"""交付前自动化自检引擎（静态语法/引用/防白屏审计 + 沙箱真实启动与 HTTP/API 探活）。

职责：
1. 静态审计（纯本地，毫秒级）：
   - 入口 HTML 是否存在且非空壳；
   - HTML 内 `<script src>` / `<link href>` 与 JS/MJS 内 ES Module `import` 是否存在断链、大小写不一致或根绝对路径 `/...`（在 `/preview/{pid}/` 与 `/sandbox-preview/{pid}/` 子路径反代下必然 404）；
   - 前端代码是否包含白屏/沙箱高发雷区：`fetch('/api/...')` 根绝对路径、`history.pushState/replaceState`、`window.alert/confirm/prompt`、CDN runtime-only Vue 与 `template:` 混用；
   - 全量 Python `ast.parse` 语法校验 + Node `node --check` JS/MJS 语法校验。
2. 真实运行探活（针对 Track B 动态/全栈项目）：
   - 通过 SandboxManager 强制重启加载最新代码并等待端口就绪；
   - 真实请求 `GET /`、`HEAD /`、首页引用的本地 CSS/JS 资源以及 `/api/health`（或首个探测到的只读 `/api/*`）；
   - 回收启动与探活期间沙箱 stderr 的 Traceback / SyntaxError / OperationalError，直接回喂给 Agent 修复。
"""

from __future__ import annotations

import ast
import asyncio
import http.client
import os
import re
import shutil
import subprocess
from dataclasses import dataclass
from pathlib import Path
from typing import Any
from urllib.parse import urljoin

from .manager import SandboxManager, get_sandbox_manager
from .policy import detect_runtime_spec

_SKIP_DIRS = frozenset(
    {
        ".git",
        ".pylibs",
        ".venv",
        "venv",
        "__pycache__",
        "node_modules",
        "dist",
        "build",
        ".next",
        ".nuxt",
    }
)

_SCRIPT_SRC_RE = re.compile(
    r"""<script\b[^>]*\bsrc\s*=\s*["']([^"']+)["']""",
    re.IGNORECASE,
)
_LINK_HREF_RE = re.compile(
    r"""<link\b[^>]*\bhref\s*=\s*["']([^"']+)["'][^>]*>""",
    re.IGNORECASE,
)
_REL_STYLESHEET_RE = re.compile(r"""\brel\s*=\s*["'][^"']*stylesheet[^"']*["']""", re.IGNORECASE)
_ES_IMPORT_RE = re.compile(
    r"""(?:^|[;\n])\s*(?:import|export)\s+(?:[^'"]+?\s+from\s+)?["']([^"']+)["']|import\s*\(\s*["']([^"']+)["']\s*\)""",
    re.MULTILINE,
)
_ROOT_API_FETCH_RE = re.compile(
    r"""\b(?:fetch|EventSource)\s*\(\s*["'`](/api/[^"'`\s]*)["'`]"""
)
_HISTORY_PUSH_RE = re.compile(r"""\b(?:window\.)?history\.(?:pushState|replaceState)\s*\(""")
_NATIVE_DIALOG_RE = re.compile(r"""(?<![.\w$])(?:window\.)?(?:alert|confirm|prompt)\s*\(""")
_API_ROUTE_HINT_RE = re.compile(r"""["'`]\.?(/api/[a-zA-Z0-9_/-]+)["'`]""")
_VUE_RUNTIME_IMPORT_RE = re.compile(r"""vue(?:\.runtime)?(?:\.esm-bundler)?(?:\.prod)?\.js""", re.IGNORECASE)
_STDERR_CRASH_RE = re.compile(
    r"""(?:Traceback \(most recent call last\)|SyntaxError:|IndentationError:|ModuleNotFoundError:|ImportError:|ReferenceError:|TypeError:|sqlite3\.OperationalError:|Address already in use|EADDRINUSE)""",
    re.IGNORECASE,
)


@dataclass(frozen=True)
class VerifyIssue:
    severity: str  # "error" | "warning"
    code: str
    message: str
    file: str = ""
    line: int = 0

    def to_dict(self) -> dict[str, Any]:
        out: dict[str, Any] = {
            "severity": self.severity,
            "code": self.code,
            "message": self.message,
        }
        if self.file:
            out["file"] = self.file
        if self.line:
            out["line"] = self.line
        return out


def _is_external_ref(ref: str) -> bool:
    s = ref.strip()
    if not s:
        return True
    lower = s.lower()
    return lower.startswith(("http://", "https://", "//", "data:", "blob:", "mailto:", "tel:", "javascript:", "#"))


def _iter_workspace_files(workspace: Path, *, suffixes: tuple[str, ...]) -> list[Path]:
    found: list[Path] = []
    if not workspace.is_dir():
        return found
    for root, dirs, files in os.walk(workspace):
        dirs[:] = sorted(d for d in dirs if d not in _SKIP_DIRS and not d.startswith("."))
        for name in sorted(files):
            if name.startswith("."):
                continue
            p = Path(root) / name
            if p.suffix.lower() in suffixes:
                found.append(p)
    return found


def _rel_str(path: Path, workspace: Path) -> str:
    try:
        return path.resolve().relative_to(workspace.resolve()).as_posix()
    except ValueError:
        return path.name


def _exact_case_exists(base_dir: Path, rel_path: str, workspace: Path) -> tuple[bool, Path]:
    """校验目标文件是否存在且大小写完全匹配（防 macOS 正常但 Linux Docker 容器 404）。"""
    clean = rel_path.split("?", 1)[0].split("#", 1)[0]
    candidate = (base_dir / clean).resolve()
    ws_resolved = workspace.resolve()
    try:
        rel_to_ws = candidate.relative_to(ws_resolved)
    except ValueError:
        return False, candidate
    if not candidate.is_file():
        return False, candidate
    cur = ws_resolved
    for part in rel_to_ws.parts:
        try:
            entries = os.listdir(cur)
        except OSError:
            return False, candidate
        if part not in entries:
            return False, candidate
        cur = cur / part
    return True, candidate


def _has_frontend_bundler(workspace: Path) -> bool:
    for pkg_path in (workspace / "package.json", workspace / "frontend" / "package.json"):
        if not pkg_path.is_file():
            continue
        try:
            text = pkg_path.read_text(encoding="utf-8", errors="replace").lower()
        except OSError:
            continue
        if any(tok in text for tok in ('"vite"', '"next"', '"nuxt"', '"webpack"', '"parcel"', '"esbuild"')):
            return True
    return False


def _find_entry_html(workspace: Path) -> Path | None:
    for rel in ("frontend/index.html", "index.html", "public/index.html"):
        p = workspace / rel
        if p.is_file():
            return p
    return None


def _check_js_syntax(js_files: list[Path], workspace: Path) -> list[VerifyIssue]:
    node_bin = shutil.which("node")
    if not node_bin or not js_files:
        return []
    issues: list[VerifyIssue] = []
    for path in js_files[:40]:
        rel = _rel_str(path, workspace)
        try:
            proc = subprocess.run(
                [node_bin, "--check", str(path)],
                capture_output=True,
                text=True,
                timeout=8,
                check=False,
            )
        except (OSError, subprocess.SubprocessError):
            continue
        if proc.returncode != 0:
            err_lines = [ln.strip() for ln in (proc.stderr or proc.stdout or "").splitlines() if ln.strip()]
            summary = " | ".join(err_lines[:3])[:300] or "JavaScript 语法错误"
            line_no = 0
            m = re.search(r":(\d+)\b", proc.stderr or "")
            if m:
                line_no = int(m.group(1))
            issues.append(
                VerifyIssue(
                    severity="error",
                    code="js_syntax_error",
                    message=f"JS 语法错误：{summary}",
                    file=rel,
                    line=line_no,
                )
            )
    return issues


def _check_py_syntax(py_files: list[Path], workspace: Path) -> list[VerifyIssue]:
    issues: list[VerifyIssue] = []
    for path in py_files[:40]:
        rel = _rel_str(path, workspace)
        try:
            source = path.read_text(encoding="utf-8", errors="replace")
            ast.parse(source, filename=rel)
        except SyntaxError as exc:
            issues.append(
                VerifyIssue(
                    severity="error",
                    code="py_syntax_error",
                    message=f"Python 语法错误：{exc.msg}",
                    file=rel,
                    line=int(exc.lineno or 0),
                )
            )
        except OSError as exc:
            issues.append(
                VerifyIssue(
                    severity="error",
                    code="file_read_error",
                    message=f"无法读取文件：{exc}",
                    file=rel,
                )
            )
    return issues


def audit_workspace_static(workspace: Path) -> tuple[list[VerifyIssue], list[dict[str, Any]]]:
    """对项目工作区做零依赖静态全检，返回 (issues, checks)。"""
    issues: list[VerifyIssue] = []
    checks: list[dict[str, Any]] = []
    spec = detect_runtime_spec(workspace)
    has_bundler = _has_frontend_bundler(workspace)

    # 1. 入口 HTML 存在性与非空检查
    entry_html = _find_entry_html(workspace)
    if entry_html is None:
        if not has_bundler:
            issues.append(
                VerifyIssue(
                    severity="error",
                    code="missing_entry_html",
                    message="未找到预览入口页（index.html 或 frontend/index.html），预览将无法打开",
                )
            )
            checks.append({"name": "entry_html", "ok": False, "detail": "缺少 index.html / frontend/index.html"})
        else:
            checks.append({"name": "entry_html", "ok": True, "detail": "检测到构建工具链项目"})
    else:
        entry_rel = _rel_str(entry_html, workspace)
        html_text = entry_html.read_text(encoding="utf-8", errors="replace")
        if len(html_text.strip()) < 20:
            issues.append(
                VerifyIssue(
                    severity="error",
                    code="empty_entry_html",
                    message="入口 HTML 内容过短或为空，可能导致白屏",
                    file=entry_rel,
                )
            )
            checks.append({"name": "entry_html", "ok": False, "detail": f"{entry_rel} 内容为空"})
        else:
            checks.append({"name": "entry_html", "ok": True, "detail": entry_rel})

        # 2. HTML 静态资源引用审计（防 404 与根绝对路径）
        html_ref_errors = 0
        raw_refs: list[tuple[str, str]] = []
        for m in _SCRIPT_SRC_RE.finditer(html_text):
            raw_refs.append(("script", m.group(1).strip()))
        for m in _LINK_HREF_RE.finditer(html_text):
            tag = m.group(0)
            if _REL_STYLESHEET_RE.search(tag):
                raw_refs.append(("stylesheet", m.group(1).strip()))

        for kind, ref in raw_refs:
            if _is_external_ref(ref):
                continue
            if ref.startswith("/"):
                if not has_bundler:
                    html_ref_errors += 1
                    fixed = "./" + ref.lstrip("/")
                    issues.append(
                        VerifyIssue(
                            severity="error",
                            code="root_absolute_asset",
                            message=f"{kind} 使用了根绝对路径 `{ref}`，在子路径反代预览下会 404，请改为 `{fixed}`",
                            file=entry_rel,
                        )
                    )
                continue
            ok_exists, _ = _exact_case_exists(entry_html.parent, ref, workspace)
            if not ok_exists and not has_bundler:
                html_ref_errors += 1
                issues.append(
                    VerifyIssue(
                        severity="error",
                        code="missing_html_asset",
                        message=f"{kind} 引用的本地文件 `{ref}` 不存在（或大小写不一致）",
                        file=entry_rel,
                    )
                )
        checks.append(
            {
                "name": "html_assets",
                "ok": html_ref_errors == 0,
                "detail": f"检查 {len(raw_refs)} 处脚本/样式引用" + (f"（发现 {html_ref_errors} 处错误）" if html_ref_errors else ""),
            }
        )

        # Vue runtime-only 白屏雷区检测
        if "importmap" in html_text and _VUE_RUNTIME_IMPORT_RE.search(html_text) and "esm-browser" not in html_text:
            issues.append(
                VerifyIssue(
                    severity="error",
                    code="vue_runtime_only_cdn",
                    message="importmap 指向了 runtime-only 版 Vue，包含 template 时会白屏，请改用 vue.esm-browser.prod.js",
                    file=entry_rel,
                )
            )

    # 3. Python 语法全检
    py_files = _iter_workspace_files(workspace, suffixes=(".py",))
    py_issues = _check_py_syntax(py_files, workspace)
    issues.extend(py_issues)
    if py_files:
        checks.append(
            {
                "name": "python_syntax",
                "ok": len(py_issues) == 0,
                "detail": f"检查 {len(py_files)} 个 .py 文件" + (f"（{len(py_issues)} 处语法错误）" if py_issues else ""),
            }
        )

    # 4. JS/MJS 语法全检 + ES Module 引用 + 白屏/沙箱雷区扫描
    js_files = _iter_workspace_files(workspace, suffixes=(".js", ".mjs"))
    js_syntax_issues = _check_js_syntax(js_files, workspace)
    issues.extend(js_syntax_issues)
    if js_files:
        checks.append(
            {
                "name": "js_syntax",
                "ok": len(js_syntax_issues) == 0,
                "detail": f"检查 {len(js_files)} 个 JS 文件" + (f"（{len(js_syntax_issues)} 处语法错误）" if js_syntax_issues else ""),
            }
        )

    frontend_js_files = [
        p for p in js_files if not _rel_str(p, workspace).startswith("backend/")
    ]
    hazard_errors = 0
    for path in frontend_js_files[:50]:
        rel = _rel_str(path, workspace)
        try:
            text = path.read_text(encoding="utf-8", errors="replace")
        except OSError:
            continue

        # ES Module import 路径校验
        for m in _ES_IMPORT_RE.finditer(text):
            specifier = (m.group(1) or m.group(2) or "").strip()
            if not specifier or _is_external_ref(specifier):
                continue
            if specifier.startswith("/"):
                if not has_bundler:
                    hazard_errors += 1
                    line_no = text.count("\n", 0, m.start()) + 1
                    issues.append(
                        VerifyIssue(
                            severity="error",
                            code="root_absolute_import",
                            message=f"ES Module 使用了根绝对路径 `{specifier}`，子路径预览下会 404，请改为相对路径",
                            file=rel,
                            line=line_no,
                        )
                    )
                continue
            if specifier.startswith(("./", "../")):
                ok_exists, _ = _exact_case_exists(path.parent, specifier, workspace)
                if not ok_exists and has_bundler:
                    ok_exists = any(
                        _exact_case_exists(path.parent, specifier + ext, workspace)[0]
                        for ext in (".js", ".mjs", ".ts", ".tsx", ".jsx", ".vue")
                    )
                if not ok_exists:
                    hazard_errors += 1
                    line_no = text.count("\n", 0, m.start()) + 1
                    issues.append(
                        VerifyIssue(
                            severity="error",
                            code="missing_module_import",
                            message=f"模块导入 `{specifier}` 对应的本地文件不存在（或大小写不一致）",
                            file=rel,
                            line=line_no,
                        )
                    )

        # fetch('/api/...') 根绝对路径检测（全栈反代下最常见 404/白屏原因）
        for m in _ROOT_API_FETCH_RE.finditer(text):
            api_path = m.group(1)
            line_no = text.count("\n", 0, m.start()) + 1
            hazard_errors += 1
            issues.append(
                VerifyIssue(
                    severity="error",
                    code="root_absolute_api_fetch",
                    message=f"接口请求使用了根绝对路径 `{api_path}`，在 `/sandbox-preview/{{pid}}/` 子路径下会 404，请改为 `.{api_path}`",
                    file=rel,
                    line=line_no,
                )
            )

        # history.pushState / replaceState 检测
        m_hist = _HISTORY_PUSH_RE.search(text)
        if m_hist:
            hazard_errors += 1
            line_no = text.count("\n", 0, m_hist.start()) + 1
            issues.append(
                VerifyIssue(
                    severity="error",
                    code="sandbox_history_api",
                    message="沙箱 iframe（opaque origin）中调用 history.pushState/replaceState 会抛 SecurityError，请改用 location.hash 或内存状态",
                    file=rel,
                    line=line_no,
                )
            )

        # window.alert/confirm/prompt 警告
        m_dlg = _NATIVE_DIALOG_RE.search(text)
        if m_dlg:
            line_no = text.count("\n", 0, m_dlg.start()) + 1
            issues.append(
                VerifyIssue(
                    severity="warning",
                    code="sandbox_native_dialog",
                    message="沙箱 CSP 会拦截 alert/confirm/prompt，建议改用页面内弹窗或 Toast",
                    file=rel,
                    line=line_no,
                )
            )

    if frontend_js_files:
        checks.append(
            {
                "name": "frontend_audit",
                "ok": hazard_errors == 0,
                "detail": f"审计 {len(frontend_js_files)} 个前端模块" + (f"（发现 {hazard_errors} 处路径/沙箱雷区）" if hazard_errors else ""),
            }
        )

    # 5. 后端监听端口 / HEAD 提示检查（非阻断 warning）
    if spec.kind in ("python", "node"):
        for candidate in ("backend/server.py", "server.py", "backend/app.py", "app.py", "backend/server.mjs", "server.mjs", "backend/server.js", "server.js"):
            p = workspace / candidate
            if not p.is_file():
                continue
            try:
                src = p.read_text(encoding="utf-8", errors="replace")
            except OSError:
                break
            if "PORT" not in src:
                issues.append(
                    VerifyIssue(
                        severity="warning",
                        code="backend_missing_port_env",
                        message="后端入口未读取环境变量 PORT，可能导致沙箱端口探测超时",
                        file=candidate,
                    )
                )
            if p.suffix == ".py" and "BaseHTTPRequestHandler" in src and "def do_HEAD" not in src:
                issues.append(
                    VerifyIssue(
                        severity="warning",
                        code="python_missing_do_head",
                        message="Python BaseHTTPRequestHandler 建议补充 do_HEAD，避免健康探针收到 501",
                        file=candidate,
                    )
                )
            break

    return issues, checks


def _http_probe_sync(
    host: str,
    port: int,
    method: str,
    path: str,
    *,
    timeout: float = 8.0,
) -> tuple[int, dict[str, str], bytes]:
    conn = http.client.HTTPConnection(host, port, timeout=timeout)
    try:
        conn.request(method, path, headers={"Host": f"{host}:{port}", "Accept-Encoding": "identity"})
        resp = conn.getresponse()
        body = resp.read(256 * 1024)
        headers = {k.lower(): v for k, v in resp.getheaders()}
        return resp.status, headers, body
    finally:
        conn.close()


def _detect_api_probe_paths(workspace: Path) -> list[str]:
    """扫描后端与前端代码，提取可安全 GET 探活的 API 路径（优先 /api/health）。"""
    found: list[str] = []
    seen: set[str] = set()
    for p in _iter_workspace_files(workspace, suffixes=(".py", ".js", ".mjs")):
        try:
            text = p.read_text(encoding="utf-8", errors="replace")
        except OSError:
            continue
        for m in _API_ROUTE_HINT_RE.finditer(text):
            route = m.group(1)
            # 跳过带路径参数占位符的路由
            if any(ch in route for ch in ("{", ":", "<", "$")):
                continue
            if route not in seen:
                seen.add(route)
                found.append(route)
    if "/api/health" in seen:
        return ["/api/health"] + [r for r in found if r != "/api/health"][:2]
    return found[:2]


async def verify_workspace(
    project_id: str,
    workspace: Path,
    *,
    manager: SandboxManager | None = None,
    run_live: bool = True,
) -> dict[str, Any]:
    """执行交付前完整自检：静态审计 + （动态项目）真实重启沙箱与 HTTP/API 探活。"""
    spec = detect_runtime_spec(workspace)
    issues, checks = audit_workspace_static(workspace)

    fatal_syntax = [i for i in issues if i.code in ("py_syntax_error", "js_syntax_error")]
    live_probed = False

    if run_live and spec.kind != "static" and not fatal_syntax:
        mgr = manager or get_sandbox_manager()
        before_logs = mgr.get_logs(project_id)
        before_seq = before_logs[-1]["seq"] if before_logs else 0
        try:
            status = await mgr.start(project_id, workspace, force_restart=True)
        except Exception as exc:
            status = {"status": "error", "error_message": str(exc), "preview_ready": False}

        target = mgr.get_proxy_target(project_id)
        if status.get("status") != "running" or not status.get("preview_ready") or target is None:
            recent_err = _collect_recent_stderr(mgr.get_logs(project_id), after_seq=before_seq)
            detail = status.get("error_message") or "服务未能在预期端口就绪"
            if recent_err:
                detail = f"{detail}\n{recent_err}"
            issues.append(
                VerifyIssue(
                    severity="error",
                    code="sandbox_start_failed",
                    message=f"沙箱真实启动失败：{detail}",
                )
            )
            checks.append({"name": "sandbox_boot", "ok": False, "detail": status.get("error_message") or "启动失败"})
        else:
            live_probed = True
            host, port = target
            checks.append({"name": "sandbox_boot", "ok": True, "detail": f"{spec.kind} 沙箱已就绪 (:{port})"})

            # 1) 探测 GET /
            try:
                st, hdrs, body = await asyncio.to_thread(_http_probe_sync, host, port, "GET", "/")
            except Exception as exc:
                issues.append(
                    VerifyIssue(
                        severity="error",
                        code="http_root_failed",
                        message=f"访问首页 GET / 失败：{exc}",
                    )
                )
                checks.append({"name": "http_root", "ok": False, "detail": str(exc)})
                st, hdrs, body = 0, {}, b""

            if st:
                ct = hdrs.get("content-type", "")
                html_body = body.decode("utf-8", errors="replace")
                if st >= 400:
                    issues.append(
                        VerifyIssue(
                            severity="error",
                            code="http_root_status",
                            message=f"首页 GET / 返回 HTTP {st}（响应片段：{html_body[:180].strip()}）",
                        )
                    )
                    checks.append({"name": "http_root", "ok": False, "detail": f"HTTP {st}"})
                elif len(html_body.strip()) < 20:
                    issues.append(
                        VerifyIssue(
                            severity="error",
                            code="http_root_empty",
                            message="首页 GET / 返回空文档，预览将白屏",
                        )
                    )
                    checks.append({"name": "http_root", "ok": False, "detail": "响应体为空"})
                else:
                    checks.append({"name": "http_root", "ok": True, "detail": f"HTTP {st} ({ct.split(';')[0] or 'html'}, {len(body)}B)"})

                    # 2) 探测首页 HTML 引用的本地 CSS/JS 资源是否都能返回 200
                    asset_urls: list[str] = []
                    for m in _SCRIPT_SRC_RE.finditer(html_body):
                        ref = m.group(1).strip()
                        if not _is_external_ref(ref):
                            asset_urls.append(ref)
                    for m in _LINK_HREF_RE.finditer(html_body):
                        if _REL_STYLESHEET_RE.search(m.group(0)):
                            ref = m.group(1).strip()
                            if not _is_external_ref(ref):
                                asset_urls.append(ref)

                    unique_assets = list(dict.fromkeys(asset_urls))[:12]
                    failed_assets: list[str] = []
                    for ref in unique_assets:
                        resolved_path = urljoin("/", ref.split("#", 1)[0])
                        try:
                            astatus, _, _ = await asyncio.to_thread(_http_probe_sync, host, port, "GET", resolved_path)
                        except Exception as exc:
                            failed_assets.append(f"{ref} ({exc})")
                            continue
                        if astatus >= 400:
                            failed_assets.append(f"{ref} (HTTP {astatus})")
                    if failed_assets:
                        issues.append(
                            VerifyIssue(
                                severity="error",
                                code="http_asset_404",
                                message="首页引用的静态资源在运行态加载失败（请检查后端静态目录定位）：" + "；".join(failed_assets),
                            )
                        )
                        checks.append({"name": "http_assets", "ok": False, "detail": f"{len(failed_assets)}/{len(unique_assets)} 失败"})
                    elif unique_assets:
                        checks.append({"name": "http_assets", "ok": True, "detail": f"{len(unique_assets)} 个本地脚本/样式全部 200"})

            # 3) 探测检测到的只读 API 路由（优先 /api/health）
            api_paths = _detect_api_probe_paths(workspace)
            api_failures: list[str] = []
            probed_api: list[str] = []
            for api_path in api_paths:
                try:
                    astatus, _, abody = await asyncio.to_thread(_http_probe_sync, host, port, "GET", api_path)
                except Exception as exc:
                    api_failures.append(f"GET {api_path} 连接失败 ({exc})")
                    continue
                probed_api.append(f"{api_path}:{astatus}")
                if astatus >= 500:
                    snippet = abody.decode("utf-8", errors="replace")[:160].strip()
                    api_failures.append(f"GET {api_path} 返回 HTTP {astatus} ({snippet})")
            if api_failures:
                issues.append(
                    VerifyIssue(
                        severity="error",
                        code="http_api_error",
                        message="后端 API 探活异常：" + "；".join(api_failures),
                    )
                )
                checks.append({"name": "http_api", "ok": False, "detail": "; ".join(api_failures)})
            elif probed_api:
                checks.append({"name": "http_api", "ok": True, "detail": ", ".join(probed_api)})

            # 4) 回收启动与探活期间沙箱 stderr 崩溃日志
            crash_text = _collect_recent_stderr(mgr.get_logs(project_id), after_seq=before_seq, crash_only=True)
            if crash_text:
                issues.append(
                    VerifyIssue(
                        severity="error",
                        code="sandbox_runtime_exception",
                        message=f"沙箱运行日志捕获到异常：\n{crash_text}",
                    )
                )

    errors = [i.to_dict() for i in issues if i.severity == "error"]
    warnings = [i.to_dict() for i in issues if i.severity == "warning"]
    passed = len(errors) == 0
    if passed:
        summary = f"自检通过（{spec.kind}，{len(checks)} 项检查全部通过" + (
            f"，{len(warnings)} 条建议）" if warnings else "）"
        )
    else:
        summary = f"自检未通过：发现 {len(errors)} 处阻断错误" + (
            f"、{len(warnings)} 条警告，请修复后重新调用 sandbox_verify"
            if warnings
            else "，请修复后重新调用 sandbox_verify"
        )

    return {
        "passed": passed,
        "runtime_kind": spec.kind,
        "live_probed": live_probed,
        "summary": summary,
        "errors": errors,
        "warnings": warnings,
        "checks": checks,
    }


def _collect_recent_stderr(
    logs: list[dict[str, Any]],
    *,
    after_seq: int = 0,
    crash_only: bool = False,
) -> str:
    lines: list[str] = []
    for entry in logs:
        if int(entry.get("seq") or 0) <= after_seq:
            continue
        stream = str(entry.get("stream") or "")
        text = str(entry.get("text") or "").strip()
        if not text:
            continue
        if crash_only:
            if stream == "stderr" and _STDERR_CRASH_RE.search(text):
                lines.append(text)
        elif stream in ("stderr", "system"):
            lines.append(text)
    return "\n".join(lines[-12:])[:1200]


def format_verify_for_agent(report: dict[str, Any]) -> str:
    """将结构化自检报告格式化为简洁清晰的 Agent 可读文本。"""
    status = "VERIFY PASSED" if report.get("passed") else "VERIFY FAILED"
    lines = [
        f"[{status}] {report.get('summary', '')}",
        f"runtime: {report.get('runtime_kind', 'static')} | live_probed: {report.get('live_probed', False)}",
    ]
    checks = report.get("checks") or []
    if checks:
        lines.append("--- checks ---")
        for chk in checks:
            mark = "OK" if chk.get("ok") else "FAIL"
            lines.append(f"[{mark}] {chk.get('name')}: {chk.get('detail', '')}")

    errors = report.get("errors") or []
    if errors:
        lines.append("--- errors (必须修复) ---")
        for err in errors:
            loc = err.get("file", "")
            if loc and err.get("line"):
                loc = f"{loc}:{err['line']}"
            prefix = f"({loc}) " if loc else ""
            lines.append(f"- [{err.get('code', 'error')}] {prefix}{err.get('message', '')}")

    warnings = report.get("warnings") or []
    if warnings:
        lines.append("--- warnings (建议优化) ---")
        for warn in warnings[:6]:
            loc = warn.get("file", "")
            if loc and warn.get("line"):
                loc = f"{loc}:{warn['line']}"
            prefix = f"({loc}) " if loc else ""
            lines.append(f"- [{warn.get('code', 'warning')}] {prefix}{warn.get('message', '')}")

    return "\n".join(lines)
