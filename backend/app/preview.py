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

# 幻灯片桥接脚本：只在 mode="slides" 项目的 index.html 里注入（紧跟错误探针）。
# 职责：找出 body > section.slide，一次只显示一页并等比缩放（设计尺寸 1280×720），
# 把 { source: "atoms-slides", type: "state", current, total, titles } 发给外层，
# 并响应外层的 { source: "atoms-slides", type: "goTo", page }。
# 找不到任何页面时不做任何事（文档按原样显示）。
# 注意：不写 history/location —— 沙箱 iframe（opaque origin）下不保证可用；初始页只读一次 hash。
SLIDES_BRIDGE_JS = """<script>
(function () {
  var SOURCE = "atoms-slides", W = 1280, H = 720;
  var slides = [], boxes = [], current = 0, total = 0;
  function post() {
    if (window.parent === window) { return; }
    var titles = slides.map(function (el) {
      var h = el.querySelector("h1,h2,h3");
      return String(el.getAttribute("data-title") || (h ? h.textContent : "") || "").trim();
    });
    try {
      window.parent.postMessage({ source: SOURCE, type: "state", current: current, total: total, titles: titles }, "*");
    } catch (e) { /* ignore */ }
  }
  function fit() {
    var s = Math.min(window.innerWidth / W, window.innerHeight / H);
    boxes.forEach(function (box) {
      box.style.width = Math.floor(W * s) + "px";
      box.style.height = Math.floor(H * s) + "px";
      box.firstChild.style.transform = "scale(" + s + ")";
    });
  }
  function show(n) {
    n = Math.max(1, Math.min(total, Number(n) || 1));
    if (n === current) { return; }
    current = n;
    boxes.forEach(function (box, i) { box.style.display = i === n - 1 ? "block" : "none"; });
    post();
  }
  function onKey(e) {
    var t = e.target;
    if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) { return; }
    if (e.key === "ArrowRight" || e.key === "ArrowDown" || e.key === "PageDown" || e.key === " ") { show(current + 1); e.preventDefault(); }
    else if (e.key === "ArrowLeft" || e.key === "ArrowUp" || e.key === "PageUp") { show(current - 1); e.preventDefault(); }
  }
  function init() {
    slides = Array.prototype.slice.call(document.body.children).filter(function (el) {
      return el.tagName === "SECTION" && el.classList.contains("slide");
    });
    if (!slides.length) { return; }
    total = slides.length;
    var style = document.createElement("style");
    style.textContent =
      "html,body{margin:0!important;height:100%!important;overflow:hidden!important}" +
      ".atoms-slide-stage{position:fixed;left:0;top:0;right:0;bottom:0;display:flex;align-items:center;justify-content:center}" +
      ".atoms-slide-box{position:relative;overflow:hidden;flex:none}" +
      ".atoms-slide-box>.slide{position:absolute!important;left:0!important;top:0!important;width:1280px!important;height:720px!important;margin:0!important;transform-origin:0 0}";
    document.head.appendChild(style);
    var stage = document.createElement("div");
    stage.className = "atoms-slide-stage";
    slides.forEach(function (el) {
      var box = document.createElement("div");
      box.className = "atoms-slide-box";
      box.style.display = "none";
      box.appendChild(el);
      stage.appendChild(box);
      boxes.push(box);
    });
    document.body.appendChild(stage);
    window.addEventListener("resize", fit);
    window.addEventListener("keydown", onKey);
    window.addEventListener("message", function (e) {
      var d = e && e.data;
      if (d && d.source === SOURCE && d.type === "goTo") { show(d.page); }
    });
    current = -1;
    show(parseInt(location.hash.slice(1), 10) || 1);
    fit();
  }
  if (document.readyState === "loading") { document.addEventListener("DOMContentLoaded", init); } else { init(); }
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


def _project_mode(pid: str) -> str | None:
    """项目不存在返回 None；存在则返回其模式（决定是否注入幻灯片桥接脚本）。"""
    conn = get_conn()
    try:
        row = conn.execute("SELECT mode FROM projects WHERE id = ?", (pid,)).fetchone()
        return None if row is None else str(row["mode"])
    finally:
        conn.close()


def _has_dot_component(resolved: Path, ws: Path) -> bool:
    try:
        rel = resolved.relative_to(ws)
    except ValueError:
        return True
    return any(part.startswith(".") for part in rel.parts)


def _inject_probe(html: str, *, slides: bool = False) -> str:
    """紧随 <head> 注入运行时错误探针；slides=True 时再接幻灯片桥接脚本。"""
    injected = ERROR_HOOK_JS + (SLIDES_BRIDGE_JS if slides else "")
    match = _HEAD_RE.search(html)
    if match:
        at = match.end()
        return html[:at] + injected + html[at:]
    return injected + html


@router.get("/{pid}")
def preview_redirect(pid: str):
    # 无尾斜杠 301 规范（防 ./src/ 相对路径解析到 /preview/src/）
    return RedirectResponse(url=f"/preview/{pid}/", status_code=301)


@router.api_route("/{pid}/{path:path}", methods=["GET", "HEAD"])
def serve_preview(pid: str, path: str):
    mode = _project_mode(pid)
    if mode is None:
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
        # 桥接脚本只进幻灯片项目的入口文件（缩略图与主预览加载的都是它）
        slides = mode == "slides" and resolved == (ws / "index.html").resolve()
        return Response(
            content=_inject_probe(html, slides=slides),
            media_type=_MIME_OVERRIDES[suffix],
            headers=base_headers,
        )

    media_type = _MIME_OVERRIDES.get(suffix) or "application/octet-stream"
    return FileResponse(resolved, media_type=media_type, headers=base_headers)
