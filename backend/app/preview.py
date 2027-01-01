"""预览管线：/preview/{pid}/* 沙箱化静态服务（设计 §10）。

四道闸：
1. resolve_in_workspace 防穿越（含 ../、绝对路径、symlink 出界）
2. 点开头路径一律拒绝（.git/.claude 等不外泄）
3. 响应头 ACAO:*（opaque origin 下 ES module/fetch 走 CORS，无此头模块加载失败）
   + index.html CSP sandbox（新窗口直接打开也被强制隔离）+ 禁缓存
4. index.html 注入运行时错误探针（紧跟 <head> 之后；无 head 则文档最前）
"""

from __future__ import annotations

import json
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
  var runtimeErrorCount = 0;
  var failedResources = [];
  var blankReported = false;
  function post(err) {
    try {
      window.parent.postMessage({ source: "atoms-preview", error: err }, "*");
    } catch (e) { /* 沙箱限制下的最后防线 */ }
  }
  window.onerror = function (message, source, lineno, colno) {
    runtimeErrorCount += 1;
    post({ kind: "runtime", message: String(message), file: String(source || ""), line: lineno || 0, col: colno || 0 });
  };
  window.addEventListener("unhandledrejection", function (event) {
    runtimeErrorCount += 1;
    var reason = event && event.reason;
    post({ kind: "runtime", message: reason && reason.message ? String(reason.message) : String(reason), file: "", line: 0 });
  });
  window.addEventListener("error", function (event) {
    var target = event && event.target;
    if (!target || target === window || !target.tagName) { return; }
    var tag = String(target.tagName).toUpperCase();
    if (tag !== "SCRIPT" && tag !== "LINK") { return; }
    var url = String(target.getAttribute("src") || target.getAttribute("href") || target.src || target.href || "");
    if (!url) { return; }
    if (failedResources.indexOf(url) === -1) { failedResources.push(url); }
    post({ kind: "resource", message: "关键资源加载失败（404 或脚本解析错误）：" + url, file: url, line: 0 });
  }, true);
  function hasVisibleContent() {
    var body = document.body;
    if (!body) { return false; }
    if (String(body.innerText || "").trim().length > 0) { return true; }
    var els = body.querySelectorAll("canvas,svg,img,video,iframe,input,button,textarea,select");
    for (var i = 0; i < els.length; i++) {
      try {
        var r = els[i].getBoundingClientRect();
        if (r && r.width >= 8 && r.height >= 8) { return true; }
      } catch (e) {}
    }
    return false;
  }
  function checkBlankScreen(attempt) {
    if (blankReported || hasVisibleContent()) { return; }
    if (attempt === 0) {
      window.setTimeout(function () { checkBlankScreen(1); }, 800);
      return;
    }
    blankReported = true;
    var msg = "检测到预览页面白屏：页面加载后未渲染任何可见文本、控件或画布内容";
    if (failedResources.length > 0) {
      msg = "检测到预览页面白屏：存在关键资源加载失败（" + failedResources.slice(0, 2).join(", ") + "）";
    } else if (runtimeErrorCount > 0) {
      msg = "检测到预览页面白屏：页面脚本在初始化阶段抛出运行时异常";
    }
    post({ kind: "blank-screen", message: msg, file: failedResources[0] || "", line: 0 });
  }
  var blankTimer = null;
  function scheduleBlankCheck() {
    if (blankTimer !== null) { return; }
    blankTimer = window.setTimeout(function () { checkBlankScreen(0); }, 2200);
  }
  var lastMeta = "";
  function postMeta() {
    try {
      var title = String(document.title || "").trim();
      var path = String((window.location && window.location.pathname) || "");
      var hash = String((window.location && window.location.hash) || "");
      var key = title + "|" + path + "|" + hash;
      if (key === lastMeta) { return; }
      lastMeta = key;
      window.parent.postMessage({ source: "atoms-preview-meta", title: title, path: path, hash: hash }, "*");
    } catch (e) {}
  }
  function watchTitle() {
    postMeta();
    try {
      var titleEl = document.querySelector("title");
      if (titleEl && typeof MutationObserver === "function") {
        new MutationObserver(postMeta).observe(titleEl, { childList: true, characterData: true, subtree: true });
      }
    } catch (e) {}
  }
  postMeta();
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", function () { watchTitle(); scheduleBlankCheck(); });
  } else {
    watchTitle();
    scheduleBlankCheck();
  }
  window.addEventListener("load", function () { postMeta(); scheduleBlankCheck(); });
  window.addEventListener("hashchange", postMeta);
  window.addEventListener("popstate", postMeta);
})();
</script>"""

STORAGE_BRIDGE_JS = """<script>
(function () {
  var SOURCE = "atoms-preview-storage";
  var UNSAFE = { __proto__: 1, constructor: 1, prototype: 1 };
  var MAX_KEYS = 200;
  var MAX_KEY_LEN = 256;

  function isSafeKey(k) {
    return typeof k === "string" && k.length > 0 && k.length <= MAX_KEY_LEN && !UNSAFE[k];
  }

  function post(msg) {
    if (window.parent === window) { return; }
    try {
      window.parent.postMessage(msg, "*");
    } catch (e) {}
  }

  function needsShim(name) {
    if (window.origin === "null") { return true; }
    try {
      var s = window[name];
      void s.length;
      return false;
    } catch (e) {
      return true;
    }
  }

  function createStorageShim(initial, notifyParent) {
    var store = Object.create(null);
    if (initial && typeof initial === "object") {
      var initKeys = Object.keys(initial);
      for (var i = 0; i < initKeys.length && i < MAX_KEYS; i++) {
        var k = initKeys[i];
        if (isSafeKey(k) && typeof initial[k] === "string") {
          store[k] = initial[k];
        }
      }
    }
    var methods = {
      getItem: function (key) {
        var k = String(key);
        return Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null;
      },
      setItem: function (key, value) {
        var k = String(key);
        var v = String(value);
        if (!isSafeKey(k)) { return; }
        if (!Object.prototype.hasOwnProperty.call(store, k) && Object.keys(store).length >= MAX_KEYS) { return; }
        store[k] = v;
        if (notifyParent) { post({ source: SOURCE, op: "set", key: k, value: v }); }
      },
      removeItem: function (key) {
        var k = String(key);
        if (!isSafeKey(k)) { return; }
        if (Object.prototype.hasOwnProperty.call(store, k)) {
          delete store[k];
          if (notifyParent) { post({ source: SOURCE, op: "remove", key: k }); }
        }
      },
      clear: function () {
        store = Object.create(null);
        if (notifyParent) { post({ source: SOURCE, op: "clear" }); }
      },
      key: function (index) {
        var keys = Object.keys(store);
        return index >= 0 && index < keys.length ? keys[index] : null;
      },
      hasOwnProperty: function (key) {
        return Object.prototype.hasOwnProperty.call(store, String(key));
      }
    };
    return new Proxy(methods, {
      get: function (target, prop) {
        if (prop === "length") { return Object.keys(store).length; }
        if (typeof prop === "string" && Object.prototype.hasOwnProperty.call(target, prop)) {
          return target[prop];
        }
        if (typeof prop === "string" && Object.prototype.hasOwnProperty.call(store, prop)) {
          return store[prop];
        }
        return undefined;
      },
      set: function (target, prop, value) {
        if (typeof prop === "string" && !Object.prototype.hasOwnProperty.call(target, prop)) {
          target.setItem(prop, value);
          return true;
        }
        return false;
      },
      deleteProperty: function (target, prop) {
        if (typeof prop === "string" && !Object.prototype.hasOwnProperty.call(target, prop)) {
          target.removeItem(prop);
          return true;
        }
        return false;
      },
      has: function (target, prop) {
        return typeof prop === "string" && (
          Object.prototype.hasOwnProperty.call(target, prop) ||
          prop === "length" ||
          Object.prototype.hasOwnProperty.call(store, prop)
        );
      },
      ownKeys: function () {
        return Object.keys(store);
      },
      getOwnPropertyDescriptor: function (target, prop) {
        if (typeof prop === "string" && Object.prototype.hasOwnProperty.call(store, prop)) {
          return { configurable: true, enumerable: true, value: store[prop], writable: true };
        }
        return undefined;
      }
    });
  }

  var initialData = window.__ATOMS_PREVIEW_STORAGE__;
  try { delete window.__ATOMS_PREVIEW_STORAGE__; } catch (e) {}

  if (needsShim("localStorage")) {
    var localShim = createStorageShim(initialData, true);
    try {
      Object.defineProperty(window, "localStorage", {
        configurable: true,
        enumerable: true,
        get: function () { return localShim; }
      });
    } catch (e) {}
  }

  if (needsShim("sessionStorage")) {
    var sessionShim = createStorageShim(null, false);
    try {
      Object.defineProperty(window, "sessionStorage", {
        configurable: true,
        enumerable: true,
        get: function () { return sessionShim; }
      });
    } catch (e) {}
  }
})();
</script>"""

# 幻灯片桥接脚本：只在 mode="slides" 项目的 index.html 里注入（紧跟错误探针与存储桥）。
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


def _project_preview_storage(pid: str) -> dict[str, str]:
    conn = get_conn()
    try:
        row = conn.execute(
            "SELECT data_json FROM preview_storage WHERE project_id = ?", (pid,)
        ).fetchone()
    finally:
        conn.close()
    if row is None or not row["data_json"]:
        return {}
    try:
        parsed = json.loads(row["data_json"])
    except ValueError:
        return {}
    if not isinstance(parsed, dict):
        return {}
    return {
        k: v
        for k, v in parsed.items()
        if isinstance(k, str)
        and 0 < len(k) <= 256
        and k not in ("__proto__", "constructor", "prototype")
        and isinstance(v, str)
    }


def _safe_json_for_script(data: dict[str, str]) -> str:
    return (
        json.dumps(data, ensure_ascii=False)
        .replace("<", "\\u003c")
        .replace(">", "\\u003e")
        .replace("&", "\\u0026")
        .replace("\u2028", "\\u2028")
        .replace("\u2029", "\\u2029")
    )


def _inject_probe(
    html: str, *, slides: bool = False, storage_data: dict[str, str] | None = None
) -> str:
    """紧随 <head> 注入运行时错误探针与存储桥；slides=True 时再接幻灯片桥接脚本。"""
    storage_boot = (
        f"<script>window.__ATOMS_PREVIEW_STORAGE__={_safe_json_for_script(storage_data)};</script>"
        if storage_data
        else ""
    )
    injected = ERROR_HOOK_JS + storage_boot + STORAGE_BRIDGE_JS + (SLIDES_BRIDGE_JS if slides else "")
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
        storage_data = _project_preview_storage(pid)
        return Response(
            content=_inject_probe(html, slides=slides, storage_data=storage_data),
            media_type=_MIME_OVERRIDES[suffix],
            headers=base_headers,
        )

    media_type = _MIME_OVERRIDES.get(suffix) or "application/octet-stream"
    return FileResponse(resolved, media_type=media_type, headers=base_headers)
