import { spawn } from "node:child_process";
import crypto from "node:crypto";
import dns from "node:dns/promises";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";

import { NodeSandboxManager, proxyToSandbox } from "./sandbox-runtime.mjs";

const sandboxManager = new NodeSandboxManager();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Load .env files without overriding already-set environment variables
function loadEnvFile(filePath) {
  if (!fs.existsSync(filePath)) return;
  const content = fs.readFileSync(filePath, "utf-8");
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#") || !line.includes("=")) continue;
    const eq = line.indexOf("=");
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (key && !(key in process.env)) {
      process.env[key] = value;
    }
  }
}

loadEnvFile(path.join(__dirname, "backend", ".env"));
loadEnvFile(path.join(__dirname, ".env"));

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || "0.0.0.0";
const STATIC_DIR = path.resolve(
  process.env.ATOMS_STATIC_DIR || path.join(__dirname, "frontend", "dist"),
);
const SEED_PRESETS_DIR = path.resolve(
  process.env.ATOMS_SEED_DIR
    ? path.join(process.env.ATOMS_SEED_DIR, "presets")
    : path.join(__dirname, "backend", "seed", "presets"),
);
const MAX_FILE_BYTES = Math.max(
  1024,
  Number(process.env.ATOMS_MAX_FILE_BYTES || 512 * 1024),
);
const MAX_SNAPSHOTS = Math.max(
  1,
  Number(process.env.ATOMS_MAX_SNAPSHOTS || 30),
);
const DAILY_TOKEN_BUDGET = Number(
  process.env.ATOMS_DAILY_TOKEN_BUDGET || 20_000_000,
);
const ALLOW_PRIVATE_PROBE = ["1", "true", "yes", "on"].includes(
  String(process.env.ATOMS_ALLOW_PRIVATE_GATEWAY_PROBE || "")
    .trim()
    .toLowerCase(),
);
const MODELS = String(process.env.ATOMS_MODELS || "")
  .split(",")
  .map((m) => m.trim())
  .filter(Boolean);

const DEFAULT_WORKSPACE_ID = "default";
const DEFAULT_WORKSPACE_NAME = "Atoms 本地工作区";
const APP_VERSION = "0.1.0";

// ---- Constants matching backend/app/preview.py ----
const CSP_SANDBOX = "sandbox allow-scripts allow-forms allow-pointer-lock";

const ERROR_HOOK_JS = `<script>
(function () {
  if (window.parent === window) { return; }
  var runtimeErrorCount = 0;
  var failedResources = [];
  var blankReported = false;
  function post(err) {
    try {
      window.parent.postMessage({ source: "atoms-preview", error: err }, "*");
    } catch (e) {}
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
</script>`;

const SLIDES_BRIDGE_JS = `<script>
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
    } catch (e) {}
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
</script>`;

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".wasm": "application/wasm",
};

// ---- Helpers ----
function nowIso() {
  return new Date().toISOString().replace(/\.\d{3}Z$/, "+00:00");
}

function newId() {
  return crypto.randomBytes(6).toString("hex");
}

function normalizeRelPath(raw) {
  if (typeof raw !== "string") return null;
  if (raw.includes("\0")) return null;
  let cleaned = raw.trim().replace(/\\/g, "/");
  if (!cleaned || cleaned.startsWith("/") || /^[A-Za-z]:/.test(cleaned)) {
    return null;
  }
  while (cleaned.startsWith("./")) cleaned = cleaned.slice(2);
  const parts = cleaned.split("/").filter(Boolean);
  if (parts.length === 0) return null;
  if (parts.some((p) => p === "." || p === ".." || p.startsWith("."))) {
    return null;
  }
  return parts.join("/");
}

function listFilesSorted(filesMap) {
  return [...filesMap.keys()].sort();
}

const STORAGE_BRIDGE_JS = `<script>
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
</script>`;

const PREVIEW_STORAGE_MAX_KEYS = 200;
const PREVIEW_STORAGE_MAX_KEY_LEN = 256;
const PREVIEW_STORAGE_MAX_BYTES = 512 * 1024;
const UNSAFE_STORAGE_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function validatePreviewStorageData(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    const err = new Error("preview storage data 必须是对象");
    err.status = 400;
    throw err;
  }
  const clean = Object.create(null);
  const entries = Object.entries(raw);
  if (entries.length > PREVIEW_STORAGE_MAX_KEYS) {
    const err = new Error(`存储键数量超过上限（${PREVIEW_STORAGE_MAX_KEYS}）`);
    err.status = 413;
    throw err;
  }
  for (const [k, v] of entries) {
    if (
      typeof k !== "string" ||
      k.length === 0 ||
      k.length > PREVIEW_STORAGE_MAX_KEY_LEN ||
      UNSAFE_STORAGE_KEYS.has(k)
    ) {
      continue;
    }
    if (typeof v !== "string") {
      continue;
    }
    clean[k] = v;
  }
  const jsonBytes = Buffer.byteLength(JSON.stringify(clean), "utf-8");
  if (jsonBytes > PREVIEW_STORAGE_MAX_BYTES) {
    const err = new Error(
      `预览存储超过大小上限（${Math.floor(PREVIEW_STORAGE_MAX_BYTES / 1024)} KB）`,
    );
    err.status = 413;
    throw err;
  }
  return clean;
}

function safeJsonForScript(value) {
  return JSON.stringify(value || {})
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

function injectProbe(html, slides = false, storageData = null) {
  const storageBoot = storageData
    ? `<script>window.__ATOMS_PREVIEW_STORAGE__=${safeJsonForScript(storageData)};</script>`
    : "";
  const injected = ERROR_HOOK_JS + storageBoot + STORAGE_BRIDGE_JS + (slides ? SLIDES_BRIDGE_JS : "");
  const match = html.match(/<head\b[^>]*>/i);
  if (match && match.index !== undefined) {
    const at = match.index + match[0].length;
    return html.slice(0, at) + injected + html.slice(at);
  }
  return injected + html;
}

// ---- Minimal pure-Node ZIP builder (uses zlib.crc32 + deflateRawSync) ----
const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let j = 0; j < 8; j++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  if (typeof zlib.crc32 === "function") {
    return zlib.crc32(buf) >>> 0;
  }
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC32_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function buildZip(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const { name, data } of entries) {
    const nameBuf = Buffer.from(name, "utf-8");
    const raw = Buffer.isBuffer(data) ? data : Buffer.from(data, "utf-8");
    const compressed = zlib.deflateRawSync(raw);
    const sum = crc32(raw);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0x0800, 6); // UTF-8
    localHeader.writeUInt16LE(8, 8); // Deflate
    localHeader.writeUInt16LE(0, 10);
    localHeader.writeUInt16LE(0, 12);
    localHeader.writeUInt32LE(sum, 14);
    localHeader.writeUInt32LE(compressed.length, 18);
    localHeader.writeUInt32LE(raw.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, compressed);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0x0800, 8);
    centralHeader.writeUInt16LE(8, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0, 14);
    centralHeader.writeUInt32LE(sum, 16);
    centralHeader.writeUInt32LE(compressed.length, 20);
    centralHeader.writeUInt32LE(raw.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + compressed.length;
  }

  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralBuf, eocd]);
}

// ---- SSRF-safe gateway probe ----
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "0.0.0.0"]);

function isDisallowedIpv4(addr) {
  const parts = addr.split(".").map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a >= 224) return true; // multicast + reserved
  return false;
}

function isDisallowedIp(addr) {
  const normalized = addr.trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (normalized.startsWith("::ffff:")) {
    const v4 = normalized.slice(7);
    if (net.isIPv4(v4)) return isDisallowedIpv4(v4);
  }
  const family = net.isIP(normalized);
  if (family === 4) return isDisallowedIpv4(normalized);
  if (family === 6) {
    if (normalized === "::1" || normalized === "::") return true;
    if (normalized.startsWith("fc") || normalized.startsWith("fd")) return true;
    if (/^fe[89ab]/.test(normalized)) return true;
    if (normalized.startsWith("ff")) return true;
    return false;
  }
  return true;
}

function tcpConnect(host, port, timeoutMs = 3000) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host, port });
    const timer = setTimeout(() => {
      socket.destroy();
      const err = new Error("timeout");
      err.code = "ETIMEDOUT";
      reject(err);
    }, timeoutMs);
    socket.once("connect", () => {
      clearTimeout(timer);
      socket.destroy();
      resolve();
    });
    socket.once("error", (err) => {
      clearTimeout(timer);
      socket.destroy();
      reject(err);
    });
  });
}

async function probeGateway(baseUrl, { blockPrivate = false } = {}) {
  const url = String(baseUrl || "").trim();
  if (!url) {
    return {
      configured: false,
      reachable: false,
      detail: "未配置模型网关（ANTHROPIC_BASE_URL）",
    };
  }
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return { configured: true, reachable: false, detail: `网关地址不合法：${url}` };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { configured: true, reachable: false, detail: `网关地址不合法：${url}` };
  }
  const host = parsed.hostname.replace(/^\[|\]$/g, "");
  const port = Number(parsed.port || (parsed.protocol === "https:" ? 443 : 80));
  if (!host) {
    return { configured: true, reachable: false, detail: `网关地址不合法：${url}` };
  }

  let targetHost = host;
  if (blockPrivate && !ALLOW_PRIVATE_PROBE) {
    const lowered = host.toLowerCase();
    if (
      LOOPBACK_HOSTS.has(lowered) ||
      lowered === "host.docker.internal" ||
      lowered.endsWith(".local")
    ) {
      return {
        configured: true,
        reachable: false,
        detail: `出于安全限制，禁止探测内网或本机地址：${host}`,
      };
    }
    if (net.isIP(lowered)) {
      if (isDisallowedIp(lowered)) {
        return {
          configured: true,
          reachable: false,
          detail: `出于安全限制，禁止探测内网或保留地址：${host}`,
        };
      }
    } else {
      let records;
      try {
        records = await dns.lookup(host, { all: true });
      } catch {
        return { configured: true, reachable: false, detail: `${host} 域名无法解析` };
      }
      for (const rec of records) {
        if (isDisallowedIp(rec.address)) {
          return {
            configured: true,
            reachable: false,
            detail: `出于安全限制，域名 ${host} 解析到内网或保留地址`,
          };
        }
      }
      if (records.length > 0) targetHost = records[0].address;
    }
  }

  try {
    await tcpConnect(targetHost, port, 3000);
    return { configured: true, reachable: true, detail: `${host}:${port} 可达` };
  } catch (err) {
    if (err?.code === "ECONNREFUSED") {
      return { configured: true, reachable: false, detail: `${host}:${port} 拒绝连接` };
    }
    if (err?.code === "ETIMEDOUT") {
      return { configured: true, reachable: false, detail: `${host}:${port} 连接超时` };
    }
    if (err?.code === "ENOTFOUND" || err?.code === "EAI_AGAIN") {
      return { configured: true, reachable: false, detail: `${host} 域名无法解析` };
    }
    return {
      configured: true,
      reachable: false,
      detail: `${host}:${port} 无法连接（${err?.code || "ERROR"}）`,
    };
  }
}

let healthGatewayCache = { at: 0, value: null };
async function cachedGatewayStatus(ttlMs = 30_000) {
  const now = Date.now();
  if (!healthGatewayCache.value || now - healthGatewayCache.at > ttlMs) {
    healthGatewayCache = {
      at: now,
      value: await probeGateway(process.env.ANTHROPIC_BASE_URL || "", {
        blockPrivate: false,
      }),
    };
  }
  return { ...healthGatewayCache.value };
}

// ---- In-memory database seeded from backend/seed/presets ----
const workspaces = new Map();
const projects = new Map(); // pid -> { id, workspace_id, name, mode, model, favorited, created_at, updated_at, files: Map, messages: [], versions: [] }
const presets = new Map(); // presetId -> { id, title, description, mode, files: Map }

function initDefaultWorkspace() {
  const now = nowIso();
  workspaces.set(DEFAULT_WORKSPACE_ID, {
    id: DEFAULT_WORKSPACE_ID,
    name: DEFAULT_WORKSPACE_NAME,
    created_at: now,
    updated_at: now,
  });
}

function readPresetFilesRecursive(rootDir, currentDir, outMap) {
  if (!fs.existsSync(currentDir)) return;
  const entries = fs.readdirSync(currentDir, { withFileTypes: true });
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    if (entry.name.startsWith(".")) continue;
    const fullPath = path.join(currentDir, entry.name);
    let stat;
    try {
      stat = fs.lstatSync(fullPath);
    } catch {
      continue;
    }
    if (stat.isSymbolicLink()) continue;
    if (stat.isDirectory()) {
      readPresetFilesRecursive(rootDir, fullPath, outMap);
    } else if (stat.isFile()) {
      const rel = normalizeRelPath(path.relative(rootDir, fullPath));
      if (!rel) continue;
      try {
        outMap.set(rel, fs.readFileSync(fullPath, "utf-8"));
      } catch {
        // skip unreadable files
      }
    }
  }
}

function loadPresetsFromDisk() {
  if (!fs.existsSync(SEED_PRESETS_DIR)) return;
  const entries = fs.readdirSync(SEED_PRESETS_DIR, { withFileTypes: true });
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const presetDir = path.join(SEED_PRESETS_DIR, entry.name);
    const manifestPath = path.join(presetDir, "preset.json");
    if (!fs.existsSync(manifestPath)) continue;
    try {
      const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf-8"));
      const id = String(manifest.id || entry.name);
      const title = String(manifest.title || "").trim();
      if (!title) continue;
      const files = new Map();
      readPresetFilesRecursive(path.join(presetDir, "files"), path.join(presetDir, "files"), files);
      presets.set(id, {
        id,
        title,
        description: String(manifest.description || "").trim(),
        mode: String(manifest.mode || "engineer"),
        files,
      });
    } catch {
      // skip malformed preset
    }
  }
}

function workspaceToDto(ws) {
  let count = 0;
  for (const p of projects.values()) {
    if (p.workspace_id === ws.id) count++;
  }
  return {
    id: ws.id,
    name: ws.name,
    is_default: ws.id === DEFAULT_WORKSPACE_ID,
    project_count: count,
    created_at: ws.created_at,
    updated_at: ws.updated_at,
  };
}

const DEFAULT_AUTO_PROJECT_NAME = "新项目";
const TITLE_SYSTEM_PROMPT = [
  "你是一个项目标题生成器。请根据用户的需求描述，起一个简洁、准确、自然的项目标题。",
  "规则：",
  "1. 与用户输入语言保持一致（中文输入输出中文标题，英文输入输出英文标题）。",
  "2. 标题要短：中文不超过 10 个字，英文不超过 5 个词。只保留最能识别这个项目的词，去掉修饰语和技术细节。",
  "3. 输出前数一下字数：超过 10 个字就再删掉修饰语，直到不超过 10 个字。",
  "4. 去掉客套词（如“请帮我”“我想做一个”“能不能”等）和结尾标点。",
  "5. 只输出标题本身，不要加引号、书名号、前缀（如“标题：”）或任何解释。",
  "示例：",
  "需求：帮我做一个待办清单应用，支持拖拽排序、分类筛选和本地存储",
  "标题：待办清单应用",
  "需求：做一个经典的魂斗罗第一关像素射击游戏，要有雪地堡垒场景和Boss战",
  "标题：魂斗罗射击游戏",
].join("\n");
const SHORTEN_TITLE_SYSTEM_PROMPT = [
  "用户觉得下面的项目标题太长。请换一个更短的标题，保留最能识别这个项目的信息。",
  "规则：",
  "1. 新标题不超过 10 个字，英文不超过 5 个词（连续的字母或数字算 1 个字）。",
  "2. 与原标题语言一致，只输出新标题本身，不要加引号、前缀或任何解释。",
].join("\n");
// 标题正文很短，但推理模型默认先输出思考，思考同样占用 max_tokens：额度太小时会被
// 思考耗尽、正文为空。首选关闭思考；网关拒绝或忽略 thinking 参数时，放开思考并给足额度重试一次。
const TITLE_MAX_TOKENS = 48;
const TITLE_MAX_TOKENS_WITH_THINKING = 2048;
// 标题字数上限（“字”的数法见 titleUnits）
const MAX_CJK_TITLE_CHARS = 10;
const MAX_LATIN_TITLE_WORDS = 5;
const MAX_LATIN_TITLE_CHARS = 48;
// 本地兜底只会截取原句、不会改写，压不到 10 个字以内，沿用较宽的上限
const FALLBACK_MAX_CJK_TITLE_CHARS = 20;

const inflightTitles = new Map();

function hasCjk(text) {
  return /[\u3400-\u9fff\uf900-\ufaff]/.test(text);
}

// “字”的数法：一个汉字（或其他单个字符）算 1 个字；连续的字母/数字串（如 “Vue3”“Q1”）整体算 1 个字
function titleUnits(text) {
  return text.match(/[A-Za-z0-9]+(?:[.+#][A-Za-z0-9]+)*|\s+|./g) || [];
}

function titleLength(text) {
  return hasCjk(text) ? titleUnits(text).length : text.trim().split(/\s+/).filter(Boolean).length;
}

function titleLimit(text) {
  return hasCjk(text) ? MAX_CJK_TITLE_CHARS : MAX_LATIN_TITLE_WORDS;
}

// 整理模型输出的标题：去引号、前缀、Markdown 包裹、换行和尾标点，不限制长度
function normalizeGeneratedTitle(raw) {
  if (typeof raw !== "string") return "";
  const firstLine = raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find(Boolean);
  if (!firstLine) return "";
  let text = firstLine
    .replace(/^#+\s*/, "")
    .replace(/\*\*|__|`/g, "")
    .replace(
      /^(?:项目标题|项目名称|项目名|标题|题目|主题|名称|Title|Project\s*Title|Project\s*Name|Name|Summary)\s*[:：\-—]\s*/i,
      "",
    )
    .replace(/[\s。\.！!？\?，,；;：:、…~·\-—]+$/, "")
    .trim();
  const pairs = [
    ['"', '"'],
    ["'", "'"],
    ["“", "”"],
    ["‘", "’"],
    ["「", "」"],
    ["『", "』"],
    ["《", "》"],
    ["【", "】"],
    ["(", ")"],
    ["（", "）"],
  ];
  let changed = true;
  while (changed && text.length >= 2) {
    changed = false;
    for (const [l, r] of pairs) {
      if (text.startsWith(l) && text.endsWith(r)) {
        const inner = text.slice(l.length, -r.length).trim();
        if (inner) {
          text = inner.replace(/[\s。\.！!？\?，,；;：:、…~·\-—]+$/, "").trim();
          changed = true;
          break;
        }
      }
    }
  }
  return text
    .replace(
      /^(?:项目标题|项目名称|项目名|标题|题目|主题|名称|Title|Project\s*Title|Project\s*Name|Name|Summary)\s*[:：\-—]\s*/i,
      "",
    )
    .replace(/\s+/g, " ")
    .replace(/[\s。\.！!？\?，,；;：:、…~·\-—]+$/, "")
    .trim();
}

// 整理格式，并限制在字数上限内（最后手段的截断，按“字”的边界）
function cleanGeneratedTitle(raw, maxCjkChars = MAX_CJK_TITLE_CHARS) {
  let text = normalizeGeneratedTitle(raw);
  if (!text) return "";
  if (hasCjk(text)) {
    const units = titleUnits(text);
    if (units.length > maxCjkChars) {
      text = units.slice(0, maxCjkChars).join("").replace(/[，,、；;：:的了和与及\s]+$/, "");
    }
  } else if (text.length > MAX_LATIN_TITLE_CHARS) {
    let cut = text.slice(0, MAX_LATIN_TITLE_CHARS);
    const lastSpace = cut.lastIndexOf(" ");
    if (lastSpace >= Math.floor(MAX_LATIN_TITLE_CHARS / 2)) cut = cut.slice(0, lastSpace);
    text = cut.replace(/[\s,;:\-]+$/, "");
  }
  return text.replace(/[\s。\.！!？\?，,；;：:、…~·\-—]+$/, "").trim();
}

function fallbackSummarizeTitle(message, mode) {
  const raw = String(message || "").trim();
  if (!raw) return DEFAULT_AUTO_PROJECT_NAME;
  const cleaned = raw
    .split("\n\n视觉风格偏好：")[0]
    .split("\n\n参考模板")[0]
    .replace(/(?:^|\s)@[A-Za-z][A-Za-z0-9_-]{1,24}(?=\s|$)/g, " ");
  const firstLine = cleaned
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find(Boolean);
  if (!firstLine) return DEFAULT_AUTO_PROJECT_NAME;
  let sentence = firstLine.split(/[。！？!?;\n]+/)[0].trim() || firstLine;
  if (hasCjk(sentence)) {
    if (sentence.length > 22) {
      const parts = sentence
        .split(/[，,、]+/)
        .map((p) => p.trim())
        .filter(Boolean);
      if (parts.length > 0) {
        let acc = parts[0];
        for (let i = 1; i < parts.length; i++) {
          if (acc.length >= 10) break;
          if (acc.length + parts[i].length <= 18) acc += parts[i];
          else break;
        }
        sentence = acc;
      }
    }
    const stripped = sentence
      .replace(
        /^(?:你好[，,\s]*|您好[，,\s]*|嗨[，,\s]*|哈喽[，,\s]*|麻烦(?:你|帮我)?|请(?:你)?(?:帮我|帮忙)?|帮我|帮忙|给我|替我|我想(?:要)?|我要|能(?:不能|否)(?:帮我)?|可以(?:帮我)?|请用[A-Za-z0-9\s\+\#\.\-]{1,24}(?:帮我)?|用[A-Za-z0-9\s\+\#\.\-]{1,24}(?:帮我)?|(?:做|建|写|生成|创建|开发|设计|制作)(?:一个|一款|一份|一套|个))+/,
        "",
      )
      .trim();
    if (stripped.length >= 3) sentence = stripped;
    const strippedEnd = sentence
      .replace(/(?:谢谢(?:大家|你)?|感谢|拜托了?|一下|吧|呀|呢|哦|哈|呗)+$/, "")
      .trim();
    if (strippedEnd.length >= 3) sentence = strippedEnd;
    sentence = sentence.replace(/^(?:一个|一款|一份|一套|个)\s*/, "").trim() || sentence;
    // 去掉客套词后仍超长，且没有可断句的标点：句中硬截会得到半截话，宁可退回默认名
    if (sentence.length > FALLBACK_MAX_CJK_TITLE_CHARS) return DEFAULT_AUTO_PROJECT_NAME;
    let title = cleanGeneratedTitle(sentence, FALLBACK_MAX_CJK_TITLE_CHARS);
    if (
      mode === "slides" &&
      title &&
      title.length <= 14 &&
      !/(演示|PPT|幻灯片|汇报|方案|规划|报告)/.test(title)
    ) {
      title = `${title}演示`;
    }
    return title || DEFAULT_AUTO_PROJECT_NAME;
  }
  const strippedEn = sentence
    .replace(
      /^(?:(?:hi|hello|hey)[,!\s]+|(?:please|pls)\s+|(?:can|could|would)\s+you\s+(?:please\s+)?|help\s+me\s+(?:to\s+)?|i\s+(?:want|would\s+like|need)\s+(?:you\s+)?to\s+|(?:build|create|make|generate|design|write)\s+(?:me\s+)?(?:a|an)\s+)+/i,
      "",
    )
    .replace(/(?:,?\s*(?:please|thanks|thank\s+you))+$/i, "")
    .trim();
  if (strippedEn.length >= 3) sentence = strippedEn;
  let title = cleanGeneratedTitle(sentence);
  if (title && /^[a-z]/.test(title)) title = title[0].toUpperCase() + title.slice(1);
  return title || DEFAULT_AUTO_PROJECT_NAME;
}

function extractTextFromLlmPayload(data) {
  if (!data || typeof data !== "object") return "";
  if (Array.isArray(data.content)) {
    const joined = data.content
      .filter((b) => b && b.type === "text" && typeof b.text === "string")
      .map((b) => b.text)
      .join("")
      .trim();
    if (joined) return joined;
  } else if (typeof data.content === "string" && data.content.trim()) {
    return data.content.trim();
  }
  if (Array.isArray(data.choices) && data.choices[0]) {
    const first = data.choices[0];
    if (typeof first?.message?.content === "string" && first.message.content.trim()) {
      return first.message.content.trim();
    }
    if (typeof first?.text === "string" && first.text.trim()) {
      return first.text.trim();
    }
  }
  return "";
}

// 请求一次模型给出的标题；失败时返回空串
async function requestTitle({ systemPrompt, userContent, baseUrl, token, model }) {
  const anthropicUrl = baseUrl.endsWith("/v1/messages")
    ? baseUrl
    : baseUrl.endsWith("/v1")
      ? `${baseUrl}/messages`
      : `${baseUrl}/v1/messages`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12_000);
  try {
    // 依次尝试：① 关闭思考（快且省）；② 放开思考并给足额度
    const common = { model, temperature: 0.2, system: systemPrompt, messages: [{ role: "user", content: userContent }] };
    for (const payload of [
      { ...common, max_tokens: TITLE_MAX_TOKENS, thinking: { type: "disabled" } },
      { ...common, max_tokens: TITLE_MAX_TOKENS_WITH_THINKING },
    ]) {
      const res = await fetch(anthropicUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "anthropic-version": "2023-06-01",
          "x-api-key": token,
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      if (res.ok) {
        const data = await res.json().catch(() => null);
        const text = extractTextFromLlmPayload(data);
        if (text) return text;
        // 有响应但没有正文（如思考占满了输出额度）：换下一种请求体
      } else if (res.status === 400 || res.status === 422) {
        // 网关不接受该请求体（如不认识 thinking 参数）：换下一种
      } else if (res.status === 404 || res.status === 405) {
        // 兼容只暴露 OpenAI /v1/chat/completions 的中转网关
        const openaiUrl = baseUrl.endsWith("/v1/chat/completions")
          ? baseUrl
          : baseUrl.endsWith("/v1")
            ? `${baseUrl}/chat/completions`
            : `${baseUrl}/v1/chat/completions`;
        const res2 = await fetch(openaiUrl, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          // chat/completions 没有通用的“关闭思考”参数，推理模型的思考同样计入 max_tokens，直接给足额度
          body: JSON.stringify({
            model,
            max_tokens: TITLE_MAX_TOKENS_WITH_THINKING,
            temperature: 0.2,
            messages: [
              { role: "system", content: systemPrompt },
              { role: "user", content: userContent },
            ],
          }),
          signal: controller.signal,
        });
        if (res2.ok) return extractTextFromLlmPayload(await res2.json().catch(() => null));
        return "";
      } else {
        return "";
      }
    }
  } catch {
    return "";
  } finally {
    clearTimeout(timer);
  }
  return "";
}

async function callLlmForTitle({ message, mode, model, byok }) {
  const isByok = Boolean(byok && byok.base_url && byok.token);
  const baseUrl = String(
    isByok ? byok.base_url : process.env.ANTHROPIC_BASE_URL || "",
  )
    .trim()
    .replace(/\/+$/, "");
  const token = String(
    isByok ? byok.token : process.env.ANTHROPIC_AUTH_TOKEN || "",
  ).trim();
  if (!baseUrl || !token) return "";

  if (isByok) {
    const gw = await probeGateway(baseUrl, { blockPrivate: true });
    if (!gw.reachable) return "";
  }

  const resolvedModel =
    String(model || (isByok ? byok.model : "") || MODELS[0] || "claude-haiku-4-5").trim();
  const hint = mode === "slides" ? "（场景：演示文稿/幻灯片）\n" : "";
  const originalRequest = String(message || "").trim().slice(0, 800);
  const request = { baseUrl, token, model: resolvedModel };

  const text = await requestTitle({
    ...request,
    systemPrompt: TITLE_SYSTEM_PROMPT,
    userContent: `${hint}用户输入：\n${originalRequest}`,
  });
  if (!text) return "";

  // 模型数不准字数：标题超长时把实际字数告诉它，请它再改短一次——硬截会得到半截话
  const title = normalizeGeneratedTitle(text);
  const length = titleLength(title);
  const limit = titleLimit(title);
  if (length <= limit) return text;
  const unit = hasCjk(title) ? "个字" : "个词";
  const shorter = await requestTitle({
    ...request,
    systemPrompt: SHORTEN_TITLE_SYSTEM_PROMPT,
    userContent: `${hint}当前标题（共 ${length} ${unit}，上限 ${limit} ${unit}）：${title}\n\n用户原始需求：\n${originalRequest}`,
  });
  return shorter || text;
}

async function summarizeProjectTitle(project, payload) {
  if (!project.auto_title) return project;
  const existing = inflightTitles.get(project.id);
  if (existing) {
    await existing;
    return project;
  }
  const job = (async () => {
    try {
      const raw = await callLlmForTitle(payload);
      const title =
        cleanGeneratedTitle(raw) || fallbackSummarizeTitle(payload.message, payload.mode);
      if (project.auto_title) {
        project.name = title.slice(0, 80);
        project.auto_title = false;
        project.updated_at = nowIso();
      }
    } finally {
      inflightTitles.delete(project.id);
    }
  })();
  inflightTitles.set(project.id, job);
  await job;
  return project;
}

function projectToDto(p) {
  return {
    id: p.id,
    workspace_id: p.workspace_id,
    name: p.name,
    mode: p.mode,
    model: p.model,
    favorited: Boolean(p.favorited),
    auto_title: Boolean(p.auto_title),
    has_preview: p.files.has("index.html"),
    created_at: p.created_at,
    updated_at: p.updated_at,
  };
}

function snapshotVersion(p, source, summary) {
  const maxSeq = p.versions.reduce((m, v) => Math.max(m, v.seq), 0);
  const seq = maxSeq + 1;
  const filesCopy = new Map(p.files);
  p.versions.push({
    seq,
    summary,
    source,
    files: filesCopy,
    created_at: nowIso(),
  });
  if (p.versions.length > MAX_SNAPSHOTS) {
    p.versions = p.versions.slice(p.versions.length - MAX_SNAPSHOTS);
  }
  p.updated_at = nowIso();
  return seq;
}

function versionsToDto(p) {
  const maxSeq = p.versions.length ? p.versions[p.versions.length - 1].seq : null;
  return p.versions.map((v) => ({
    seq: v.seq,
    summary: v.summary,
    source: v.source,
    files: listFilesSorted(v.files),
    created_at: v.created_at,
    current: v.seq === maxSeq,
  }));
}

function clonePreset(presetId, { name, model, workspaceId } = {}) {
  const preset = presets.get(presetId);
  if (!preset) {
    const err = new Error(`预置 ${presetId} 不存在`);
    err.status = 404;
    throw err;
  }
  if (preset.files.size === 0) {
    const err = new Error(`预置 ${presetId} 没有文件`);
    err.status = 409;
    throw err;
  }
  const pid = newId();
  const now = nowIso();
  const targetWs =
    workspaceId && workspaces.has(workspaceId.trim())
      ? workspaceId.trim()
      : DEFAULT_WORKSPACE_ID;
  const project = {
    id: pid,
    workspace_id: targetWs,
    name: String(name || "").trim() || preset.title,
    mode: preset.mode || "engineer",
    model: model ?? null,
    favorited: false,
    created_at: now,
    updated_at: now,
    files: new Map(preset.files),
    messages: [],
    versions: [],
    previewStorage: { data: Object.create(null), updated_at: 0 },
  };
  projects.set(pid, project);
  snapshotVersion(project, "preset", `来自预置：${preset.title}`);
  return project;
}

initDefaultWorkspace();
loadPresetsFromDisk();

// ---- HTTP response helpers ----
function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
  });
  res.end(body);
}

function sendError(res, status, detail) {
  sendJson(res, status, { detail });
}

function sendSseSingle(res, frame) {
  res.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });
  res.write(`data: ${JSON.stringify(frame)}\n\n`);
  res.end();
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > 10 * 1024 * 1024) {
        reject(Object.assign(new Error("Payload too large"), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (chunks.length === 0) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf-8")));
      } catch {
        reject(Object.assign(new Error("Invalid JSON"), { status: 400 }));
      }
    });
    req.on("error", reject);
  });
}

let frontendBuildPromise = null;

function ensureFrontendBuilt() {
  const indexHtml = path.join(STATIC_DIR, "index.html");
  if (fs.existsSync(indexHtml)) {
    return Promise.resolve();
  }
  if (frontendBuildPromise) {
    return frontendBuildPromise;
  }
  const frontendDir = path.join(__dirname, "frontend");
  if (!fs.existsSync(path.join(frontendDir, "package.json"))) {
    return Promise.resolve();
  }
  console.log("[atoms-demo] frontend/dist missing; building in background...");
  frontendBuildPromise = new Promise((resolve) => {
    const child = spawn("npm", ["--prefix", frontendDir, "exec", "--", "vite", "build"], {
      cwd: __dirname,
      stdio: "inherit",
      env: process.env,
    });
    child.on("close", (code) => {
      if (code === 0) {
        console.log("[atoms-demo] background frontend build completed.");
      } else {
        console.error(`[atoms-demo] background frontend build exited with code ${code}`);
      }
      frontendBuildPromise = null;
      resolve();
    });
    child.on("error", (err) => {
      console.error("[atoms-demo] failed to start background frontend build:", err.message);
      frontendBuildPromise = null;
      resolve();
    });
  });
  return frontendBuildPromise;
}

async function serveStaticFile(res, method, pathname) {
  if (!fs.existsSync(path.join(STATIC_DIR, "index.html"))) {
    await ensureFrontendBuilt();
  }
  if (!fs.existsSync(STATIC_DIR)) {
    sendError(res, 503, "Frontend build directory not found. Run npm run build first.");
    return;
  }
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    sendError(res, 400, "Bad path");
    return;
  }
  const rel = decoded === "/" ? "index.html" : decoded.replace(/^\/+/, "");
  const resolved = path.resolve(STATIC_DIR, rel);
  if (!resolved.startsWith(STATIC_DIR + path.sep) && resolved !== STATIC_DIR) {
    sendError(res, 403, "Forbidden");
    return;
  }
  let target = resolved;
  if (!fs.existsSync(target) || fs.statSync(target).isDirectory()) {
    target = path.join(STATIC_DIR, "index.html");
  }
  if (!fs.existsSync(target)) {
    sendError(res, 404, "Not found");
    return;
  }
  const ext = path.extname(target).toLowerCase();
  const contentType = MIME_TYPES[ext] || "application/octet-stream";
  const headers = { "Content-Type": contentType };
  if (ext === ".html" || ext === ".htm") {
    headers["Cache-Control"] = "no-cache";
  }
  if (method === "HEAD") {
    headers["Content-Length"] = fs.statSync(target).size;
    res.writeHead(200, headers);
    res.end();
    return;
  }
  const content = fs.readFileSync(target);
  headers["Content-Length"] = content.length;
  res.writeHead(200, headers);
  res.end(content);
}

// ---- Router ----
async function handleRequest(req, res) {
  const method = (req.method || "GET").toUpperCase();
  const urlObj = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
  const pathname = urlObj.pathname;

  // ---- Sandbox proxied preview routes ----
  if (pathname.startsWith("/sandbox-preview/")) {
    const rest = pathname.slice("/sandbox-preview/".length);
    if (!rest.includes("/")) {
      res.writeHead(301, {
        Location: `/sandbox-preview/${encodeURIComponent(decodeURIComponent(rest))}/`,
      });
      res.end();
      return;
    }
    const slashIdx = rest.indexOf("/");
    let pid;
    let rawRel;
    try {
      pid = decodeURIComponent(rest.slice(0, slashIdx));
      rawRel = rest.slice(slashIdx);
    } catch {
      sendError(res, 400, "Bad path");
      return;
    }
    const project = projects.get(pid);
    if (!project) {
      sendError(res, 404, "项目不存在");
      return;
    }
    const target = sandboxManager.getProxyTarget(pid);
    if (!target) {
      sendError(res, 503, "沙箱未启动，请先启动沙箱后再使用代理预览");
      return;
    }
    sandboxManager.touch(pid);
    const upstreamPath = (rawRel || "/") + (urlObj.search || "");
    await proxyToSandbox({
      req,
      res,
      target,
      upstreamPath,
      project,
      injectHtml: (html, opts) => injectProbe(html, opts.slides, opts.storageData),
      cspSandbox: CSP_SANDBOX,
    });
    return;
  }

  // ---- Preview sandbox routes ----
  if (pathname.startsWith("/preview/")) {
    const rest = pathname.slice("/preview/".length);
    if (!rest.includes("/")) {
      res.writeHead(301, { Location: `/preview/${encodeURIComponent(decodeURIComponent(rest))}/` });
      res.end();
      return;
    }
    const slashIdx = rest.indexOf("/");
    let pid;
    let rawRel;
    try {
      pid = decodeURIComponent(rest.slice(0, slashIdx));
      rawRel = decodeURIComponent(rest.slice(slashIdx + 1));
    } catch {
      sendError(res, 400, "Bad path");
      return;
    }
    const project = projects.get(pid);
    if (!project) {
      sendError(res, 404, "项目不存在");
      return;
    }
    if (!rawRel || rawRel.endsWith("/")) rawRel += "index.html";
    const rel = normalizeRelPath(rawRel);
    if (!rel || !project.files.has(rel)) {
      sendError(res, 404, "文件不存在");
      return;
    }
    const ext = path.extname(rel).toLowerCase();
    const baseHeaders = {
      "Access-Control-Allow-Origin": "*",
      "Cache-Control": "no-store",
      "Content-Security-Policy": CSP_SANDBOX,
      "X-Content-Type-Options": "nosniff",
      "Content-Type": MIME_TYPES[ext] || "application/octet-stream",
    };
    let body = project.files.get(rel);
    if (ext === ".html" || ext === ".htm") {
      const injectSlides = project.mode === "slides" && rel === "index.html";
      body = injectProbe(body, injectSlides, project.previewStorage?.data || null);
    }
    const buf = Buffer.from(body, "utf-8");
    baseHeaders["Content-Length"] = buf.length;
    res.writeHead(200, baseHeaders);
    if (method === "HEAD") {
      res.end();
      return;
    }
    res.end(buf);
    return;
  }

  // ---- API routes ----
  if (pathname.startsWith("/api/")) {
    try {
      if (pathname === "/api/health" && method === "GET") {
        const gw = await cachedGatewayStatus();
        sendJson(res, 200, {
          ok: true,
          version: APP_VERSION,
          gateway: gw,
          env_config: {
            base_url: String(process.env.ANTHROPIC_BASE_URL || "").trim(),
            api_key_configured: Boolean(String(process.env.ANTHROPIC_AUTH_TOKEN || "").trim()),
            default_model: MODELS[0] || "",
          },
          budget: { used: 0, limit: DAILY_TOKEN_BUDGET, exhausted: false },
          metrics: {
            sandbox: sandboxManager.getMetrics(),
          },
        });
        return;
      }

      if (pathname === "/api/gateway/probe" && method === "POST") {
        const body = await readJsonBody(req);
        const targetUrl = String(body.base_url || "").trim();
        if (!targetUrl) {
          sendJson(res, 200, {
            configured: false,
            reachable: false,
            detail: "请先填写 API Base URL",
          });
          return;
        }
        const status = await probeGateway(targetUrl, { blockPrivate: true });
        sendJson(res, 200, status);
        return;
      }

      if (pathname === "/api/models" && method === "GET") {
        sendJson(res, 200, { models: MODELS });
        return;
      }

      // Workspaces
      if (pathname === "/api/workspaces" && method === "GET") {
        const list = [...workspaces.values()].sort((a, b) => {
          if (a.id === DEFAULT_WORKSPACE_ID) return -1;
          if (b.id === DEFAULT_WORKSPACE_ID) return 1;
          return a.created_at.localeCompare(b.created_at);
        });
        sendJson(res, 200, list.map(workspaceToDto));
        return;
      }

      if (pathname === "/api/workspaces" && method === "POST") {
        const body = await readJsonBody(req);
        const name = String(body.name || "").trim().slice(0, 40);
        if (!name) {
          sendError(res, 422, "工作区名称不能为空");
          return;
        }
        const now = nowIso();
        const ws = { id: newId(), name, created_at: now, updated_at: now };
        workspaces.set(ws.id, ws);
        sendJson(res, 200, workspaceToDto(ws));
        return;
      }

      const wsMatch = pathname.match(/^\/api\/workspaces\/([^/]+)$/);
      if (wsMatch) {
        const wid = decodeURIComponent(wsMatch[1]);
        const ws = workspaces.get(wid);
        if (method === "PATCH") {
          if (!ws) return sendError(res, 404, "工作区不存在");
          const body = await readJsonBody(req);
          const name = String(body.name || "").trim().slice(0, 40);
          if (!name) return sendError(res, 422, "工作区名称不能为空");
          ws.name = name;
          ws.updated_at = nowIso();
          sendJson(res, 200, workspaceToDto(ws));
          return;
        }
        if (method === "DELETE") {
          if (wid === DEFAULT_WORKSPACE_ID) {
            return sendError(res, 400, "默认工作区不可删除");
          }
          if (!ws) return sendError(res, 404, "工作区不存在");
          let deleted = 0;
          for (const [pid, p] of [...projects.entries()]) {
            if (p.workspace_id === wid) {
              projects.delete(pid);
              deleted++;
            }
          }
          workspaces.delete(wid);
          sendJson(res, 200, { ok: true, id: wid, deleted_projects: deleted });
          return;
        }
      }

      // Presets
      if (pathname === "/api/presets" && method === "GET") {
        const list = [...presets.values()]
          .sort((a, b) => a.id.localeCompare(b.id))
          .map((p) => ({
            id: p.id,
            title: p.title,
            description: p.description,
            mode: p.mode,
            file_count: p.files.size,
          }));
        sendJson(res, 200, list);
        return;
      }

      const presetCloneMatch = pathname.match(/^\/api\/presets\/([^/]+)\/clone$/);
      if (presetCloneMatch && method === "POST") {
        const presetId = decodeURIComponent(presetCloneMatch[1]);
        const body = await readJsonBody(req);
        try {
          const project = clonePreset(presetId, {
            name: body.name,
            model: body.model ?? null,
            workspaceId: body.workspace_id ?? null,
          });
          sendJson(res, 200, projectToDto(project));
        } catch (err) {
          sendError(res, err.status || 400, err.message);
        }
        return;
      }

      // Projects collection
      if (pathname === "/api/projects" && method === "GET") {
        const wsFilter = (urlObj.searchParams.get("workspace_id") || "").trim();
        const list = [...projects.values()]
          .filter((p) => !wsFilter || p.workspace_id === wsFilter)
          .sort((a, b) => b.updated_at.localeCompare(a.updated_at))
          .map(projectToDto);
        sendJson(res, 200, list);
        return;
      }

      if (pathname === "/api/projects" && method === "POST") {
        const body = await readJsonBody(req);
        const targetWs = String(body.workspace_id || "").trim() || DEFAULT_WORKSPACE_ID;
        if (!workspaces.has(targetWs)) return sendError(res, 404, "工作区不存在");
        const pid = newId();
        const now = nowIso();
        const mode = ["engineer", "team", "slides"].includes(body.mode)
          ? body.mode
          : "engineer";
        const rawName = String(body.name || "").trim().slice(0, 80);
        const autoTitle = Boolean(body.auto_title) && !rawName;
        const project = {
          id: pid,
          workspace_id: targetWs,
          name: rawName || (autoTitle ? DEFAULT_AUTO_PROJECT_NAME : "未命名项目"),
          mode,
          model: body.model ?? null,
          favorited: false,
          auto_title: autoTitle,
          created_at: now,
          updated_at: now,
          files: new Map(),
          messages: [],
          versions: [],
          previewStorage: { data: Object.create(null), updated_at: 0 },
        };
        projects.set(pid, project);
        sendJson(res, 200, projectToDto(project));
        return;
      }

      // Project subroutes
      const projMatch = pathname.match(/^\/api\/projects\/([^/]+)(.*)$/);
      if (projMatch) {
        const pid = decodeURIComponent(projMatch[1]);
        const sub = projMatch[2] || "";
        const project = projects.get(pid);
        if (!project) return sendError(res, 404, "项目不存在");

        if (sub === "" && method === "GET") {
          sendJson(res, 200, {
            project: projectToDto(project),
            messages: project.messages,
            versions: versionsToDto(project),
            files: listFilesSorted(project.files),
            run: { active: false, turn_id: null },
          });
          return;
        }

        if (sub === "" && method === "PATCH") {
          const body = await readJsonBody(req);
          const name = String(body.name || "").trim().slice(0, 80);
          if (!name) return sendError(res, 422, "项目名称不能为空");
          project.name = name;
          project.auto_title = false;
          project.updated_at = nowIso();
          sendJson(res, 200, projectToDto(project));
          return;
        }

        if (sub === "/title" && method === "POST") {
          const body = await readJsonBody(req);
          await summarizeProjectTitle(project, {
            message: String(body.message || ""),
            mode: body.mode || project.mode,
            model: body.model ?? project.model,
            byok: body.byok ?? null,
          });
          sendJson(res, 200, projectToDto(project));
          return;
        }

        if (sub === "" && method === "DELETE") {
          sandboxManager.stop(project, "项目已删除");
          projects.delete(pid);
          sendJson(res, 200, { ok: true, id: pid });
          return;
        }

        // Sandbox lifecycle, exec & live logs
        if (sub === "/sandbox" && method === "GET") {
          sendJson(res, 200, sandboxManager.statusDto(project));
          return;
        }

        if (sub === "/sandbox/start" && method === "POST") {
          const body = await readJsonBody(req);
          const dto = await sandboxManager.start(project, {
            command: body.command ?? null,
            forceRestart: Boolean(body.force_restart),
          });
          sendJson(res, 200, dto);
          return;
        }

        if (sub === "/sandbox/restart" && method === "POST") {
          const body = await readJsonBody(req);
          const dto = await sandboxManager.start(project, {
            command: body.command ?? null,
            forceRestart: true,
          });
          sendJson(res, 200, dto);
          return;
        }

        if (sub === "/sandbox/stop" && method === "POST") {
          sendJson(res, 200, sandboxManager.stop(project, "用户手动停止"));
          return;
        }

        if (sub === "/sandbox/keepalive" && method === "POST") {
          sandboxManager.touch(pid);
          sendJson(res, 200, { ok: true });
          return;
        }

        if (sub === "/sandbox/exec" && method === "POST") {
          const body = await readJsonBody(req);
          const cmd = String(body.command || "").trim();
          if (!cmd) return sendError(res, 422, "执行命令不能为空");
          const result = await sandboxManager.exec(project, {
            command: cmd,
            timeoutSec: body.timeout_sec ?? null,
            source: body.source === "agent" ? "agent" : "terminal",
          });
          sendJson(res, 200, result);
          return;
        }

        if (sub === "/sandbox/verify" && method === "POST") {
          const live = urlObj.searchParams.get("live") !== "false";
          const report = await verifyProjectWorkspace(project, { live });
          sendJson(res, 200, report);
          return;
        }

        if (sub === "/sandbox/logs" && method === "GET") {
          sendJson(res, 200, { logs: sandboxManager.getLogs(pid) });
          return;
        }

        if (sub === "/sandbox/logs" && method === "DELETE") {
          sandboxManager.clearLogs(pid);
          sendJson(res, 200, { ok: true });
          return;
        }

        if (sub === "/sandbox/logs/stream" && method === "GET") {
          sandboxManager.streamLogs(project, req, res);
          return;
        }

        if (sub === "/favorite" && method === "PATCH") {
          const body = await readJsonBody(req);
          project.favorited = Boolean(body.favorited);
          sendJson(res, 200, projectToDto(project));
          return;
        }

        if (sub === "/preview-storage" && method === "GET") {
          const store = project.previewStorage || { data: {}, updated_at: 0 };
          sendJson(res, 200, {
            data: store.data || {},
            updated_at: Number(store.updated_at || 0),
          });
          return;
        }

        if (sub === "/preview-storage" && method === "PUT") {
          const body = await readJsonBody(req);
          const clean = validatePreviewStorageData(body.data);
          const updatedAt =
            typeof body.updated_at === "number" && Number.isFinite(body.updated_at)
              ? body.updated_at
              : Date.now();
          project.previewStorage = { data: clean, updated_at: updatedAt };
          sendJson(res, 200, {
            ok: true,
            updated_at: updatedAt,
            count: Object.keys(clean).length,
          });
          return;
        }

        if (sub === "/preview-storage" && method === "DELETE") {
          project.previewStorage = { data: Object.create(null), updated_at: Date.now() };
          sendJson(res, 200, { ok: true });
          return;
        }

        if (sub === "/run" && method === "GET") {
          sendJson(res, 200, { active: false, turn_id: null });
          return;
        }

        if (sub === "/run/stream" && method === "GET") {
          res.writeHead(204);
          res.end();
          return;
        }

        if (sub === "/stop" && method === "POST") {
          sendError(res, 404, "无进行中的任务");
          return;
        }

        if (sub === "/chat" && method === "POST") {
          const body = await readJsonBody(req);
          const probeBase = body?.byok?.base_url || process.env.ANTHROPIC_BASE_URL || "";
          if (!String(probeBase).trim()) {
            sendSseSingle(res, {
              type: "RUN_ERROR",
              code: "gateway_unreachable",
              message: "未配置模型网关（ANTHROPIC_BASE_URL），且当前 Node.js 预览环境不包含 Python claude-agent-sdk 运行时。",
            });
            return;
          }
          sendSseSingle(res, {
            type: "RUN_ERROR",
            code: "agent_runtime_unavailable",
            message: "当前在线环境为 Node.js 运行时，无法直接执行原仓库的 Python claude-agent-sdk 智能体进程。你仍可克隆预置作品、在线编辑源码、实时预览、管理版本回滚及导出 ZIP/PPTX。",
          });
          return;
        }

        if (sub === "/export" && method === "GET") {
          const entries = listFilesSorted(project.files).map((rel) => ({
            name: rel,
            data: project.files.get(rel),
          }));
          const zipBuf = buildZip(entries);
          const safeName = pid.replace(/[^A-Za-z0-9._-]/g, "_") || "project";
          res.writeHead(200, {
            "Content-Type": "application/zip",
            "Content-Disposition": `attachment; filename="${safeName}.zip"`,
            "Content-Length": zipBuf.length,
          });
          res.end(zipBuf);
          return;
        }

        // Files
        if (sub === "/files" && method === "GET") {
          const rawPath = urlObj.searchParams.get("path") || "";
          if (!rawPath) {
            sendJson(res, 200, { files: listFilesSorted(project.files) });
            return;
          }
          const rel = normalizeRelPath(rawPath);
          if (!rel || !project.files.has(rel)) {
            return sendError(res, 404, "文件不存在");
          }
          const content = project.files.get(rel);
          if (Buffer.byteLength(content, "utf-8") > MAX_FILE_BYTES) {
            return sendError(res, 413, `文件超过大小上限（${Math.floor(MAX_FILE_BYTES / 1024)} KB）`);
          }
          sendJson(res, 200, { path: rel, content });
          return;
        }

        if (sub === "/files" && method === "PUT") {
          const body = await readJsonBody(req);
          const rel = normalizeRelPath(body.path);
          if (!rel) return sendError(res, 400, "路径越界 workspace");
          const content = String(body.content ?? "");
          if (Buffer.byteLength(content, "utf-8") > MAX_FILE_BYTES) {
            return sendError(res, 413, `文件超过大小上限（${Math.floor(MAX_FILE_BYTES / 1024)} KB）`);
          }
          project.files.set(rel, content);
          sandboxManager.syncWorkspaceIfRunning(project);
          const seq = snapshotVersion(project, "edit", `手动编辑 ${rel}`);
          sendJson(res, 200, { ok: true, path: rel, seq });
          return;
        }

        if (sub === "/files/rename" && method === "POST") {
          const body = await readJsonBody(req);
          const oldRel = normalizeRelPath(body.old_path);
          const newRel = normalizeRelPath(body.new_path);
          if (!oldRel || !newRel) return sendError(res, 400, "路径越界 workspace");
          if (!project.files.has(oldRel)) return sendError(res, 404, "原文件不存在");
          if (newRel !== oldRel && project.files.has(newRel)) {
            return sendError(res, 409, "目标文件已存在");
          }
          const content = project.files.get(oldRel);
          project.files.delete(oldRel);
          project.files.set(newRel, content);
          sandboxManager.syncWorkspaceIfRunning(project);
          const seq = snapshotVersion(project, "edit", `重命名 ${oldRel} → ${newRel}`);
          sendJson(res, 200, { ok: true, old_path: oldRel, new_path: newRel, seq });
          return;
        }

        if (sub === "/files" && method === "DELETE") {
          const rawPath = urlObj.searchParams.get("path") || "";
          if (!rawPath) return sendError(res, 400, "请指定要删除的文件路径");
          const rel = normalizeRelPath(rawPath);
          if (!rel) return sendError(res, 400, "路径越界 workspace");
          if (!project.files.has(rel)) return sendError(res, 404, "文件不存在");
          project.files.delete(rel);
          sandboxManager.syncWorkspaceIfRunning(project);
          const seq = snapshotVersion(project, "edit", `删除文件 ${rel}`);
          sendJson(res, 200, { ok: true, path: rel, seq });
          return;
        }

        // Versions
        const verRestoreMatch = sub.match(/^\/versions\/(\d+)\/restore$/);
        if (verRestoreMatch && method === "POST") {
          const seq = Number(verRestoreMatch[1]);
          const ver = project.versions.find((v) => v.seq === seq);
          if (!ver) return sendError(res, 404, `版本 v${seq} 不存在`);
          project.files = new Map(ver.files);
          sandboxManager.syncWorkspaceIfRunning(project);
          const newSeq = snapshotVersion(project, "restore", `回滚至 v${seq}`);
          sendJson(res, 200, { seq: newSeq, source: "restore", summary: `回滚至 v${seq}` });
          return;
        }

        const verMatch = sub.match(/^\/versions\/(\d+)$/);
        if (verMatch && method === "GET") {
          const seq = Number(verMatch[1]);
          const ver = project.versions.find((v) => v.seq === seq);
          if (!ver) return sendError(res, 404, `版本 v${seq} 不存在`);
          const rawPath = urlObj.searchParams.get("path") || "";
          if (!rawPath) {
            sendJson(res, 200, {
              seq: ver.seq,
              summary: ver.summary,
              source: ver.source,
              created_at: ver.created_at,
              files: listFilesSorted(ver.files),
            });
            return;
          }
          const rel = normalizeRelPath(rawPath);
          if (!rel || !ver.files.has(rel)) {
            return sendError(res, 404, "快照中不存在该文件");
          }
          sendJson(res, 200, { seq, path: rel, content: ver.files.get(rel) });
          return;
        }
      }

      sendError(res, 404, "Not found");
    } catch (err) {
      sendError(res, err.status || 500, err.message || "Internal server error");
    }
    return;
  }

  // ---- Frontend static SPA ----
  await serveStaticFile(res, method, pathname);
}

function _httpProbeLocal(host, port, method, reqPath, timeoutMs = 8000) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host, port, method, path: reqPath, headers: { Host: `${host}:${port}`, "Accept-Encoding": "identity" }, timeout: timeoutMs },
      (resp) => {
        const chunks = [];
        resp.on("data", (c) => chunks.push(c));
        resp.on("end", () => {
          resolve({
            status: resp.statusCode || 0,
            headers: resp.headers || {},
            body: Buffer.concat(chunks).toString("utf-8"),
          });
        });
      },
    );
    req.on("timeout", () => {
      req.destroy(new Error("probe timeout"));
    });
    req.on("error", reject);
    req.end();
  });
}

async function verifyProjectWorkspace(project, { live = true } = {}) {
  const issues = [];
  const checks = [];
  const filesMap = project.files || new Map();
  const hasFile = (rel) => filesMap.has(rel);
  const entryKey = hasFile("frontend/index.html")
    ? "frontend/index.html"
    : hasFile("index.html")
      ? "index.html"
      : null;

  const isExternal = (ref) =>
    !ref || /^(?:https?:|\/\/|data:|blob:|mailto:|tel:|javascript:|#)/i.test(ref.trim());

  if (!entryKey) {
    issues.push({ severity: "error", code: "missing_entry_html", message: "未找到预览入口页（index.html 或 frontend/index.html）" });
    checks.push({ name: "entry_html", ok: false, detail: "缺少入口 HTML" });
  } else {
    const html = String(filesMap.get(entryKey) || "");
    if (html.trim().length < 20) {
      issues.push({ severity: "error", code: "empty_entry_html", file: entryKey, message: "入口 HTML 内容过短或为空" });
      checks.push({ name: "entry_html", ok: false, detail: `${entryKey} 为空` });
    } else {
      checks.push({ name: "entry_html", ok: true, detail: entryKey });
    }
    const baseDir = entryKey.includes("/") ? entryKey.slice(0, entryKey.lastIndexOf("/") + 1) : "";
    const refs = [];
    for (const m of html.matchAll(/<script\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/gi)) refs.push(["script", m[1].trim()]);
    for (const m of html.matchAll(/<link\b[^>]*\bhref\s*=\s*["']([^"']+)["'][^>]*>/gi)) {
      if (/\brel\s*=\s*["'][^"']*stylesheet[^"']*["']/i.test(m[0])) refs.push(["stylesheet", m[1].trim()]);
    }
    let refErrs = 0;
    for (const [kind, ref] of refs) {
      if (isExternal(ref)) continue;
      if (ref.startsWith("/")) {
        refErrs += 1;
        issues.push({
          severity: "error",
          code: "root_absolute_asset",
          file: entryKey,
          message: `${kind} 使用了根绝对路径 ${ref}，请改为 ./${ref.replace(/^\/+/, "")}`,
        });
        continue;
      }
      const clean = ref.split("?")[0].split("#")[0];
      const joined = path.posix.normalize(baseDir + clean);
      if (!filesMap.has(joined)) {
        refErrs += 1;
        issues.push({
          severity: "error",
          code: "missing_html_asset",
          file: entryKey,
          message: `${kind} 引用的本地文件 ${ref} 不存在`,
        });
      }
    }
    checks.push({ name: "html_assets", ok: refErrs === 0, detail: `检查 ${refs.length} 处脚本/样式引用` });
  }

  for (const [rel, content] of filesMap.entries()) {
    if (rel.startsWith("backend/") || !/\.(?:js|mjs)$/i.test(rel)) continue;
    const text = String(content || "");
    const rootApi = text.match(/\b(?:fetch|EventSource)\s*\(\s*["'`](\/api\/[^"'`\s]*)["'`]/);
    if (rootApi) {
      issues.push({
        severity: "error",
        code: "root_absolute_api_fetch",
        file: rel,
        message: `接口请求使用了根绝对路径 ${rootApi[1]}，请改为 .${rootApi[1]}`,
      });
    }
    if (/\b(?:window\.)?history\.(?:pushState|replaceState)\s*\(/.test(text)) {
      issues.push({
        severity: "error",
        code: "sandbox_history_api",
        file: rel,
        message: "沙箱 iframe 禁止调用 history.pushState/replaceState，请改用 location.hash",
      });
    }
  }

  const sbStatus = sandboxManager.statusDto(project);
  const runtimeKind = sbStatus.runtime_kind || "static";
  let liveProbed = false;
  if (live && runtimeKind !== "static") {
    try {
      const started = await sandboxManager.start(project, { forceRestart: true });
      const target = sandboxManager.getProxyTarget(project.id);
      if (started.status !== "running" || !started.preview_ready || !target) {
        issues.push({ severity: "error", code: "sandbox_start_failed", message: started.error_message || "沙箱启动失败" });
        checks.push({ name: "sandbox_boot", ok: false, detail: started.error_message || "启动失败" });
      } else {
        liveProbed = true;
        checks.push({ name: "sandbox_boot", ok: true, detail: `${runtimeKind} 沙箱已就绪 (:${target.port})` });
        const rootResp = await _httpProbeLocal(target.host, target.port, "GET", "/");
        if (rootResp.status >= 400 || rootResp.body.trim().length < 20) {
          issues.push({ severity: "error", code: "http_root_status", message: `GET / 异常 (HTTP ${rootResp.status})` });
          checks.push({ name: "http_root", ok: false, detail: `HTTP ${rootResp.status}` });
        } else {
          checks.push({ name: "http_root", ok: true, detail: `HTTP ${rootResp.status} (${rootResp.body.length}B)` });
        }
      }
    } catch (err) {
      issues.push({ severity: "error", code: "sandbox_start_failed", message: String(err?.message || err) });
      checks.push({ name: "sandbox_boot", ok: false, detail: String(err?.message || err) });
    }
  }

  const errors = issues.filter((i) => i.severity === "error");
  const warnings = issues.filter((i) => i.severity === "warning");
  const passed = errors.length === 0;
  return {
    passed,
    runtime_kind: runtimeKind,
    live_probed: liveProbed,
    summary: passed
      ? `自检通过（${runtimeKind}，${checks.length} 项检查全部通过）`
      : `自检未通过：发现 ${errors.length} 处阻断错误`,
    errors,
    warnings,
    checks,
  };
}

const server = http.createServer((req, res) => {
  void handleRequest(req, res);
});

server.listen(PORT, HOST, () => {
  console.log(
    `[atoms-demo] listening on http://${HOST}:${PORT} (presets: ${presets.size})`,
  );
  if (!fs.existsSync(path.join(STATIC_DIR, "index.html"))) {
    void ensureFrontendBuilt();
  }
});

function shutdown(signal) {
  console.log(`[atoms-demo] received ${signal}, shutting down...`);
  sandboxManager.shutdownAll();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 2000).unref();
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
