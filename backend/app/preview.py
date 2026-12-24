"""预览管线：/preview/{pid}/* 沙箱化静态服务（设计 §10）。

四道闸：
1. resolve_in_workspace 防穿越（含 ../、绝对路径、symlink 出界）
2. 点开头路径一律拒绝（.git/.claude 等不外泄）
3. 响应头 ACAO:*（opaque origin 下 ES module/fetch 走 CORS，无此头模块加载失败）
   + index.html CSP sandbox（新窗口直接打开也被强制隔离）+ 禁缓存
4. index.html 注入运行时错误探针（紧跟 <head> 之后；无 head 则文档最前）
"""

from __future__ import annotations

import re
from pathlib import Path

from fastapi import APIRouter, HTTPException, Response
from fastapi.responses import FileResponse, RedirectResponse

from .agent.cage import resolve_in_workspace
from .config import get_settings
from .db import get_conn

router = APIRouter(prefix="/preview", tags=["preview"])

CSP_SANDBOX = "sandbox allow-scripts allow-forms allow-pointer-lock"

ERROR_HOOK_JS = """<script>
(function () {
  if (window.parent === window) { return; }
  function post(err) {
    try {
      window.parent.postMessage({ source: "atoms-preview", error: err }, "*");
    } catch (e) { /* 沙箱限制下的最后防线 */ }
  }
  window.onerror = function (message, source, lineno, colno) {
    post({ message: String(message), file: String(source || ""), line: lineno || 0, col: colno || 0 });
  };
  window.addEventListener("unhandledrejection", function (event) {
    var reason = event && event.reason;
    post({ message: reason && reason.message ? String(reason.message) : String(reason), file: "", line: 0 });
  });
})();
</script>"""

_HEAD_RE = re.compile(r"<head\b[^>]*>", re.IGNORECASE)

# 显式 MIME（避免不同 Python 小版本的 mimetypes 差异）
_MIME_OVERRIDES = {
    ".html": "text/html; charset=utf-8",
    ".htm": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".svg": "image/svg+xml",
    ".txt": "text/plain; charset=utf-8",
}


def _project_exists(pid: str) -> bool:
    conn = get_conn()
    try:
        return conn.execute("SELECT 1 FROM projects WHERE id = ?", (pid,)).fetchone() is not None
    finally:
        conn.close()


def _has_dot_component(resolved: Path, ws: Path) -> bool:
    try:
        rel = resolved.relative_to(ws)
    except ValueError:
        return True
    return any(part.startswith(".") for part in rel.parts)


def _inject_probe(html: str) -> str:
    match = _HEAD_RE.search(html)
    if match:
        at = match.end()
        return html[:at] + ERROR_HOOK_JS + html[at:]
    return ERROR_HOOK_JS + html


@router.get("/{pid}")
def preview_redirect(pid: str):
    # 无尾斜杠 301 规范（防 ./src/ 相对路径解析到 /preview/src/）
    return RedirectResponse(url=f"/preview/{pid}/", status_code=301)


@router.api_route("/{pid}/{path:path}", methods=["GET", "HEAD"])
def serve_preview(pid: str, path: str):
    if not _project_exists(pid):
        raise HTTPException(404, "项目不存在")

    ws = get_settings().workspace_of(pid)
    if not path or path.endswith("/"):
        path += "index.html"

    resolved = resolve_in_workspace(ws, path)
    if resolved is None or not resolved.is_file():
        raise HTTPException(404, "文件不存在")
    if _has_dot_component(resolved, ws.resolve()):
        raise HTTPException(404, "文件不存在")

    # CSP sandbox 与 nosniff 必须对所有响应生效：SVG 直接打开也能在应用源下执行脚本
    # （可读同源 sessionStorage），只给 HTML 加头是不够的（评审 M4）。
    base_headers = {
        "Access-Control-Allow-Origin": "*",
        "Cache-Control": "no-store",
        "Content-Security-Policy": CSP_SANDBOX,
        "X-Content-Type-Options": "nosniff",
    }

    suffix = resolved.suffix.lower()
    if suffix in (".html", ".htm"):
        html = resolved.read_text(encoding="utf-8", errors="replace")
        return Response(
            content=_inject_probe(html),
            media_type=_MIME_OVERRIDES[suffix],
            headers=base_headers,
        )

    media_type = _MIME_OVERRIDES.get(suffix) or "application/octet-stream"
    return FileResponse(resolved, media_type=media_type, headers=base_headers)
