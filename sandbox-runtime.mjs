import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";

const MAX_LOG_LINES = 1000;
const MAX_COMMAND_LEN = 2000;
const MAX_OUTPUT_CHARS = 32000;
const DEFAULT_IDLE_TIMEOUT_SEC = Math.max(
  60,
  Number(process.env.ATOMS_SANDBOX_IDLE_TIMEOUT_SEC || 600),
);
const DEFAULT_MAX_CONCURRENT = Math.max(
  1,
  Number(process.env.ATOMS_SANDBOX_MAX_CONCURRENT || 4),
);
const DEFAULT_EXEC_TIMEOUT_SEC = Math.max(
  5,
  Number(process.env.ATOMS_SANDBOX_EXEC_TIMEOUT_SEC || 30),
);

const SANDBOX_ROOT = path.join(os.tmpdir(), "atoms-sandboxes");

const SENSITIVE_ENV_TOKENS = [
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
];

const BLOCKED_COMMAND_PATTERNS = [
  {
    re: /(?:^|[\s;|&`$(])(?:sudo|su|doas|chroot|nsenter|unshare|mount|umount)\b/,
    reason: "禁止提权或命名空间逃逸命令",
  },
  {
    re: /(?:^|[\s;|&`$(])(?:docker|podman|kubectl|crictl|systemctl|service|shutdown|reboot|halt|poweroff)\b/,
    reason: "禁止操作宿主机容器或系统服务",
  },
  {
    re: /(?:^|[\s;|&`$(])(?:kill|pkill|killall)\b|\bos\.kill\s*\(/,
    reason: "受限沙箱禁止手动 kill/pkill 结束进程（易误杀自身或宿主）；重启服务请交由平台自动重启",
  },
  {
    re: /\/proc\/(?:self|\d+|1)\/|['"]\/proc['"]|listdir\s*\([^)]*proc|glob\s*\([^)]*proc/,
    reason: "受限沙箱禁止读取或遍历 /proc 进程信息；重启服务请交由平台自动重启",
  },
  {
    re: /\/etc\/(?:shadow|gshadow|sudoers|passwd)/,
    reason: "禁止读取系统敏感认证文件",
  },
  {
    re: /\/var\/run\/docker\.sock/,
    reason: "禁止访问宿主机 Docker Socket",
  },
  {
    re: /rm\s+-[a-zA-Z]*r[a-zA-Z]*f[a-zA-Z]*\s+\/(?:\s|$|\*)/,
    reason: "禁止根目录破坏性删除",
  },
  {
    re: /:\(\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;/,
    reason: "禁止 Fork 炸弹",
  },
  {
    re: /(?:^|[\s'"=])(?:\.\.\/)+(?:\.\.|etc|proc|sys|root|home|var|usr|app|data)/,
    reason: "禁止越界访问工作区外部路径",
  },
];

const HOP_BY_HOP = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailers",
  "transfer-encoding",
  "upgrade",
  "content-length",
  "content-encoding",
  "host",
]);

function nowIso() {
  return new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
}

export function buildSafeEnv(extra = {}, sourceEnv = process.env) {
  const env = {
    PATH: sourceEnv.PATH || "/usr/local/bin:/usr/bin:/bin",
    HOME: "/tmp",
    TMPDIR: "/tmp",
    LANG: "C.UTF-8",
    LC_ALL: "C.UTF-8",
    TERM: "xterm-256color",
    PYTHONUNBUFFERED: "1",
    PYTHONDONTWRITEBYTECODE: "1",
    NODE_ENV: "development",
    ATOMS_SANDBOX: "1",
  };
  for (const [k, v] of Object.entries(extra || {})) {
    const upper = String(k).toUpperCase();
    if (SENSITIVE_ENV_TOKENS.some((tok) => upper.includes(tok))) continue;
    env[String(k)] = String(v);
  }
  return env;
}

export function validateSandboxCommand(command) {
  const raw = String(command || "").trim();
  if (!raw) return { ok: false, reason: "命令不能为空" };
  if (raw.length > MAX_COMMAND_LEN) {
    return { ok: false, reason: `命令长度超过上限（${MAX_COMMAND_LEN} 字符）` };
  }
  if (raw.includes("\0")) return { ok: false, reason: "命令包含非法空字符" };
  for (const { re, reason } of BLOCKED_COMMAND_PATTERNS) {
    if (re.test(raw)) return { ok: false, reason };
  }
  for (const tok of raw.split(/\s+/)) {
    if (
      tok.startsWith("/") &&
      ["/etc/", "/proc/", "/sys/", "/root/", "/home/", "/var/", "/data/", "/app/"].some((p) =>
        tok.startsWith(p),
      )
    ) {
      return { ok: false, reason: `受限沙箱禁止访问路径：${tok}` };
    }
  }
  return { ok: true, reason: "" };
}

export function scrubOutput(text, wsDir) {
  let out = String(text || "");
  if (wsDir) {
    out = out.split(wsDir).join("/workspace");
  }
  out = out.split(SANDBOX_ROOT).join("/workspace");
  if (out.length > MAX_OUTPUT_CHARS) {
    return { text: `${out.slice(0, MAX_OUTPUT_CHARS)}\n... (输出已截断)`, truncated: true };
  }
  return { text: out, truncated: false };
}

function canonicalizeJson(value) {
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalizeJson(item)).join(",")}]`;
  }
  if (value && typeof value === "object") {
    const keys = Object.keys(value).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalizeJson(value[k])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

export function computeNodeDepsHash(pkg) {
  const payload = {};
  for (const key of ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"]) {
    if (pkg && typeof pkg === "object" && pkg[key] && typeof pkg[key] === "object" && Object.keys(pkg[key]).length > 0) {
      payload[key] = pkg[key];
    }
  }
  return crypto.createHash("sha256").update(canonicalizeJson(payload)).digest("hex").slice(0, 12);
}

export function computePythonReqsHash(reqsText) {
  const lines = String(reqsText || "")
    .split(/\r?\n/)
    .map((ln) => ln.trim())
    .filter((ln) => ln && !ln.startsWith("#"));
  return crypto.createHash("sha256").update(lines.join("\n")).digest("hex").slice(0, 12);
}

function buildNodeInstallPrefix(pkg) {
  const hasDeps = Boolean(
    pkg &&
      typeof pkg === "object" &&
      ((pkg.dependencies && Object.keys(pkg.dependencies).length > 0) ||
        (pkg.devDependencies && Object.keys(pkg.devDependencies).length > 0)),
  );
  if (!hasDeps) return "";
  const hash = computeNodeDepsHash(pkg);
  return `([ -d node_modules ] && [ "$(cat node_modules/.atoms-deps-hash 2>/dev/null)" = "${hash}" ] || (npm install --no-audit --no-fund && mkdir -p node_modules && printf '%s' '${hash}' > node_modules/.atoms-deps-hash)) && `;
}

function buildPythonInstallPrefix(reqFile, reqsText) {
  const hash = computePythonReqsHash(reqsText);
  return `([ -d .pylibs ] && [ "$(cat .pylibs/.atoms-deps-hash 2>/dev/null)" = "${hash}" ] || (python3 -m pip install --no-cache-dir --target ./.pylibs -r ${reqFile} && mkdir -p .pylibs && printf '%s' '${hash}' > .pylibs/.atoms-deps-hash)) && `;
}

export function detectRuntimeSpec(filesMap, port = 4173) {
  const has = (name) => filesMap.has(name);
  if (has("package.json")) {
    try {
      const pkg = JSON.parse(filesMap.get("package.json") || "{}");
      const scripts = pkg && typeof pkg === "object" ? pkg.scripts || {} : {};
      const installPrefix = buildNodeInstallPrefix(pkg);
      if (scripts.dev) {
        const devScript = String(scripts.dev || "").toLowerCase();
        const isBundler = ["vite", "next", "nuxt", "astro", "svelte-kit"].some((tok) =>
          devScript.includes(tok),
        );
        const devArgs = isBundler ? ` -- --host 127.0.0.1 --port ${port}` : "";
        return {
          kind: "node",
          startCommand: `${installPrefix}PORT=${port} HOST=127.0.0.1 npm run dev${devArgs}`,
          quickCommands: [
            { label: "查看文件", command: "ls -la" },
            { label: "安装依赖", command: "npm install --no-audit --no-fund" },
            scripts.build
              ? { label: "执行构建", command: "npm run build" }
              : { label: "Node 版本", command: "node -v" },
            scripts.test
              ? { label: "运行测试", command: "npm test" }
              : { label: "查看配置", command: "cat package.json" },
          ],
        };
      }
      if (scripts.start) {
        return {
          kind: "node",
          startCommand: `${installPrefix}PORT=${port} HOST=127.0.0.1 npm start`,
          quickCommands: [
            { label: "查看文件", command: "ls -la" },
            { label: "安装依赖", command: "npm install --no-audit --no-fund" },
            scripts.test
              ? { label: "运行测试", command: "npm test" }
              : { label: "Node 版本", command: "node -v" },
          ],
        };
      }
    } catch {
      // ignore invalid package.json
    }
  }
  if (has("backend/package.json")) {
    try {
      const bpkg = JSON.parse(filesMap.get("backend/package.json") || "{}");
      const bscripts = bpkg && typeof bpkg === "object" ? bpkg.scripts || {} : {};
      const bInstall = buildNodeInstallPrefix(bpkg);
      if (bscripts.start) {
        return {
          kind: "node",
          startCommand: `cd backend && ${bInstall}PORT=${port} HOST=127.0.0.1 npm start`,
          quickCommands: [
            { label: "查看文件", command: "ls -la backend frontend" },
            { label: "安装后端依赖", command: "cd backend && npm install --no-audit --no-fund" },
          ],
        };
      }
      if (bscripts.dev) {
        return {
          kind: "node",
          startCommand: `cd backend && ${bInstall}PORT=${port} HOST=127.0.0.1 npm run dev`,
          quickCommands: [
            { label: "查看文件", command: "ls -la backend frontend" },
            { label: "安装后端依赖", command: "cd backend && npm install --no-audit --no-fund" },
          ],
        };
      }
    } catch {
      // ignore invalid backend/package.json
    }
  }
  for (const entry of [
    "server.mjs",
    "server.js",
    "app.mjs",
    "app.js",
    "backend/server.mjs",
    "backend/server.js",
  ]) {
    if (has(entry)) {
      return {
        kind: "node",
        startCommand: `PORT=${port} HOST=127.0.0.1 node ${entry}`,
        quickCommands: [
          { label: "查看文件", command: "ls -la" },
          { label: "语法检查", command: `node --check ${entry}` },
          { label: "Node 版本", command: "node -v" },
        ],
      };
    }
  }
  const reqFile = ["requirements.txt", "backend/requirements.txt"].find((c) => has(c)) || null;
  for (const entry of [
    "server.py",
    "app.py",
    "main.py",
    "backend/server.py",
    "backend/app.py",
    "backend/main.py",
  ]) {
    if (has(entry)) {
      const startCommand = reqFile
        ? `${buildPythonInstallPrefix(reqFile, filesMap.get(reqFile) || "")}PYTHONPATH=./.pylibs PORT=${port} HOST=127.0.0.1 python3 ${entry}`
        : `PORT=${port} HOST=127.0.0.1 python3 ${entry}`;
      const quickCommands = reqFile
        ? [
            { label: "查看文件", command: "ls -la" },
            {
              label: "安装依赖",
              command: `python3 -m pip install --no-cache-dir --target ./.pylibs -r ${reqFile}`,
            },
            { label: "语法检查", command: `python3 -m py_compile ${entry}` },
          ]
        : [
            { label: "查看文件", command: "ls -la" },
            { label: "语法检查", command: `python3 -m py_compile ${entry}` },
            { label: "Python 版本", command: "python3 --version" },
          ];
      return {
        kind: "python",
        startCommand,
        quickCommands,
      };
    }
  }
  return {
    kind: "static",
    startCommand: `node -e "<isolated-static-server>" (port ${port})`,
    isBuiltinStatic: true,
    quickCommands: [
      { label: "查看文件", command: "ls -la" },
      { label: "检查入口页", command: "head -n 25 index.html" },
      { label: "Node 版本", command: "node -v && pwd" },
    ],
  };
}

function pickFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

function waitPortReady(host, port, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve) => {
    const attempt = () => {
      const sock = net.createConnection({ host, port });
      sock.once("connect", () => {
        sock.destroy();
        resolve(true);
      });
      sock.once("error", () => {
        sock.destroy();
        if (Date.now() >= deadline) {
          resolve(false);
        } else {
          setTimeout(attempt, 180);
        }
      });
    };
    attempt();
  });
}

function safeProjectDir(projectId) {
  const clean = String(projectId).replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 64) || "project";
  const resolved = path.resolve(SANDBOX_ROOT, clean);
  if (!resolved.startsWith(SANDBOX_ROOT + path.sep)) {
    throw new Error("Invalid sandbox workspace path");
  }
  return resolved;
}

function syncProjectFilesToDisk(project, wsDir) {
  fs.mkdirSync(wsDir, { recursive: true });
  const keep = new Set();
  for (const [rel, content] of project.files.entries()) {
    const target = path.resolve(wsDir, rel);
    if (!target.startsWith(wsDir + path.sep)) continue;
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content, "utf-8");
    keep.add(target);
  }
  // 清理已从内存项目删除的文件（保留 node_modules / 隐藏目录 / 运行时 SQLite 数据目录与库文件）
  const isRuntimeDataFile = (name) =>
    /\.(?:db|db-wal|db-shm|db-journal|sqlite|sqlite3)$/i.test(name);
  const walk = (dir) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (
        ent.name === "node_modules" ||
        ent.name === "__pycache__" ||
        ent.name === "data" ||
        ent.name.startsWith(".")
      ) {
        continue;
      }
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        walk(full);
      } else if (!keep.has(full) && !isRuntimeDataFile(ent.name)) {
        try {
          fs.unlinkSync(full);
        } catch {
          // ignore
        }
      }
    }
  };
  walk(wsDir);
}

// 隔离静态预览子进程脚本：仅绑定 127.0.0.1:<PORT> 服务当前 cwd
const ISOLATED_STATIC_SERVER_JS = `
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const root = process.cwd();
const port = Number(process.env.PORT || 4173);
const MIME = {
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
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8"
};
const server = http.createServer((req, res) => {
  const urlPath = (req.url || "/").split("?")[0];
  let decoded = "/";
  try { decoded = decodeURIComponent(urlPath); } catch { res.writeHead(400); res.end("Bad path"); return; }
  let rel = decoded === "/" ? "index.html" : decoded.replace(/^\\/+/, "");
  if (rel.endsWith("/")) rel += "index.html";
  const target = path.resolve(root, rel);
  if (!target.startsWith(root + path.sep) && target !== root) { res.writeHead(403); res.end("Forbidden"); return; }
  if (!fs.existsSync(target) || fs.statSync(target).isDirectory()) { res.writeHead(404); res.end("Not found"); return; }
  const ext = path.extname(target).toLowerCase();
  const data = fs.readFileSync(target);
  res.writeHead(200, { "Content-Type": MIME[ext] || "application/octet-stream", "Content-Length": data.length });
  res.end(req.method === "HEAD" ? undefined : data);
});
server.listen(port, "127.0.0.1", () => {
  console.log("[sandbox-http] listening on http://127.0.0.1:" + port);
});
process.on("SIGTERM", () => server.close(() => process.exit(0)));
`;

function killProcessGroup(child) {
  if (!child || child.exitCode !== null || child.killed) return;
  try {
    process.kill(-child.pid, "SIGTERM");
  } catch {
    try {
      child.kill("SIGTERM");
    } catch {
      // ignore
    }
  }
  setTimeout(() => {
    if (child.exitCode === null) {
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        try {
          child.kill("SIGKILL");
        } catch {
          // ignore
        }
      }
    }
  }, 1500).unref();
}

export class NodeSandboxManager {
  constructor({ idleTimeoutSec = DEFAULT_IDLE_TIMEOUT_SEC, maxConcurrent = DEFAULT_MAX_CONCURRENT } = {}) {
    this.states = new Map();
    this.idleTimeoutSec = Math.max(1, Number(idleTimeoutSec || DEFAULT_IDLE_TIMEOUT_SEC));
    this.maxConcurrent = Math.max(1, Number(maxConcurrent || DEFAULT_MAX_CONCURRENT));
    this.execTimeoutSec = DEFAULT_EXEC_TIMEOUT_SEC;
    this.dockerAvailable = false;
    this.metrics = {
      starts_total: 0,
      starts_failed: 0,
      ready_total: 0,
      crashes_detected: 0,
      lru_evictions: 0,
      idle_reaps: 0,
      _start_ms_sum: 0,
      _start_ms_count: 0,
      last_start_ms: null,
    };
    this._reaper = setInterval(() => {
      void this.reapIdleOnce();
    }, 15000);
    this._reaper.unref();
  }

  getMetrics() {
    let active = 0;
    for (const s of this.states.values()) {
      if (s.status === "starting" || s.status === "running") active += 1;
    }
    return {
      starts_total: this.metrics.starts_total,
      starts_failed: this.metrics.starts_failed,
      ready_total: this.metrics.ready_total,
      crashes_detected: this.metrics.crashes_detected,
      lru_evictions: this.metrics.lru_evictions,
      idle_reaps: this.metrics.idle_reaps,
      avg_start_ms:
        this.metrics._start_ms_count > 0
          ? Math.round(this.metrics._start_ms_sum / this.metrics._start_ms_count)
          : null,
      last_start_ms: this.metrics.last_start_ms,
      active,
      max_concurrent: this.maxConcurrent,
    };
  }

  _withLock(state, fn) {
    const prev = state.lockChain || Promise.resolve();
    const next = prev.then(fn, fn);
    state.lockChain = next.catch(() => {});
    return next;
  }

  _evictLruIfNeeded(excludePid) {
    const evicted = [];
    while (true) {
      const activeOthers = [];
      for (const [pid, st] of this.states.entries()) {
        if (pid !== excludePid && (st.status === "starting" || st.status === "running")) {
          activeOthers.push([pid, st]);
        }
      }
      if (activeOthers.length < this.maxConcurrent) break;
      const candidates = activeOthers.filter(([, st]) => st.status === "running" && st.activeExecs === 0);
      if (candidates.length === 0) break;
      candidates.sort((a, b) => (a[1].lastActiveMs || 0) - (b[1].lastActiveMs || 0));
      const [victimPid, victimState] = candidates[0];
      this._stopInternal(victimState, `超出最大并发沙箱上限（${this.maxConcurrent}），LRU 自动休眠`);
      this.metrics.lru_evictions += 1;
      evicted.push(victimPid);
    }
    return evicted;
  }

  _stateOf(pid) {
    let state = this.states.get(pid);
    if (!state) {
      state = {
        projectId: pid,
        driver: "subprocess",
        status: "stopped",
        child: null,
        runtimeKind: "static",
        startCommand: null,
        proxyHost: "127.0.0.1",
        proxyPort: null,
        previewReady: false,
        startedAt: null,
        lastActiveAt: null,
        lastActiveMs: 0,
        errorMessage: null,
        activeExecs: 0,
        logs: [],
        nextSeq: 1,
        subscribers: new Set(),
        wsDir: safeProjectDir(pid),
        lockChain: Promise.resolve(),
      };
      this.states.set(pid, state);
    }
    return state;
  }

  _appendLog(state, stream, source, text) {
    const entry = {
      seq: state.nextSeq++,
      timestamp: nowIso(),
      stream,
      source,
      text: String(text || ""),
    };
    state.logs.push(entry);
    if (state.logs.length > MAX_LOG_LINES) {
      state.logs.splice(0, state.logs.length - MAX_LOG_LINES);
    }
    this._publish(state, "log", entry);
    return entry;
  }

  _publish(state, event, data) {
    const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of [...state.subscribers]) {
      try {
        res.write(payload);
      } catch {
        state.subscribers.delete(res);
      }
    }
  }

  _touch(state) {
    state.lastActiveMs = Date.now();
    state.lastActiveAt = nowIso();
  }

  touch(pid) {
    const state = this.states.get(pid);
    if (state && state.status === "running") {
      this._touch(state);
    }
  }

  syncWorkspaceIfRunning(project) {
    const state = this.states.get(project.id);
    if (!state || state.status !== "running") return;
    try {
      syncProjectFilesToDisk(project, state.wsDir);
    } catch {
      // ignore
    }
  }

  getProxyTarget(pid) {
    const state = this.states.get(pid);
    if (!state || state.status !== "running" || !state.proxyPort) return null;
    return { host: state.proxyHost, port: state.proxyPort };
  }

  statusDto(project) {
    const state = this._stateOf(project.id);
    const spec = detectRuntimeSpec(project.files);
    let idleRemaining = null;
    if (state.status === "running" && state.lastActiveMs > 0) {
      const elapsedSec = Math.floor((Date.now() - state.lastActiveMs) / 1000);
      idleRemaining = Math.max(0, this.idleTimeoutSec - elapsedSec);
    }
    const ready = state.status === "running" && state.previewReady;
    return {
      project_id: project.id,
      driver: state.driver,
      available_driver: this.dockerAvailable ? "docker" : "subprocess",
      docker_available: this.dockerAvailable,
      status: state.status,
      container_id: null,
      pid: state.child && state.child.exitCode === null ? state.child.pid : null,
      runtime_kind: state.status !== "stopped" ? state.runtimeKind : spec.kind,
      start_command: state.status !== "stopped" ? state.startCommand : spec.startCommand,
      preview_port: state.proxyPort,
      preview_ready: ready,
      preview_url: ready ? `/sandbox-preview/${encodeURIComponent(project.id)}/` : null,
      started_at: state.startedAt,
      last_active_at: state.lastActiveAt,
      idle_timeout_sec: this.idleTimeoutSec,
      idle_remaining_sec: idleRemaining,
      error_message: state.errorMessage,
      quick_commands: spec.quickCommands,
    };
  }

  start(project, { command = null, forceRestart = false } = {}) {
    const state = this._stateOf(project.id);
    return this._withLock(state, () => this._startLocked(state, project, { command, forceRestart }));
  }

  async _startLocked(state, project, { command = null, forceRestart = false } = {}) {
    if (
      state.status === "running" &&
      state.child &&
      state.child.exitCode === null &&
      !forceRestart
    ) {
      syncProjectFilesToDisk(project, state.wsDir);
      this._touch(state);
      return this.statusDto(project);
    }

    if (state.child) {
      this._stopInternal(state, "重启前清理旧实例");
    }

    this._evictLruIfNeeded(project.id);

    state.status = "starting";
    state.previewReady = false;
    state.errorMessage = null;
    this._publish(state, "status", this.statusDto(project));
    const startedMs = Date.now();

    try {
      syncProjectFilesToDisk(project, state.wsDir);
      const port = await pickFreePort();
      const spec = detectRuntimeSpec(project.files, port);
      const override = command ? String(command).trim() : "";

      if (override) {
        const check = validateSandboxCommand(override);
        if (!check.ok) {
          throw Object.assign(new Error(check.reason), { status: 400 });
        }
      }

      const env = buildSafeEnv({ PORT: String(port), HOST: "127.0.0.1" });
      let child;
      let displayCmd;

      if (!override && spec.isBuiltinStatic) {
        displayCmd = `isolated-static-server --port ${port}`;
        this._appendLog(
          state,
          "system",
          "lifecycle",
          `[subprocess] 启动隔离静态预览服务（端口 ${port}）`,
        );
        child = spawn(process.execPath, ["-e", ISOLATED_STATIC_SERVER_JS], {
          cwd: state.wsDir,
          env,
          detached: true,
          stdio: ["ignore", "pipe", "pipe"],
        });
      } else {
        displayCmd = override || spec.startCommand;
        const check = validateSandboxCommand(displayCmd);
        if (!check.ok) {
          throw Object.assign(new Error(check.reason), { status: 400 });
        }
        this._appendLog(
          state,
          "system",
          "lifecycle",
          `[subprocess] 启动隔离运行服务（端口 ${port}）：${displayCmd}`,
        );
        child = spawn("/bin/sh", ["-c", displayCmd], {
          cwd: state.wsDir,
          env,
          detached: true,
          stdio: ["ignore", "pipe", "pipe"],
        });
      }

      state.child = child;
      state.runtimeKind = spec.kind;
      state.startCommand = displayCmd;
      state.proxyHost = "127.0.0.1";
      state.proxyPort = port;

      const pump = (streamObj, streamName) => {
        if (!streamObj) return;
        let carry = "";
        streamObj.on("data", (buf) => {
          carry += buf.toString("utf-8");
          const lines = carry.split(/\r?\n/);
          carry = lines.pop() || "";
          for (const ln of lines) {
            const cleaned = scrubOutput(ln, state.wsDir).text;
            if (cleaned) this._appendLog(state, streamName, "preview", cleaned);
          }
        });
        streamObj.on("end", () => {
          if (carry.trim()) {
            this._appendLog(state, streamName, "preview", scrubOutput(carry, state.wsDir).text);
          }
        });
      };

      pump(child.stdout, "stdout");
      pump(child.stderr, "stderr");

      child.once("exit", (code, sig) => {
        if (state.child !== child) return;
        state.child = null;
        state.previewReady = false;
        state.proxyPort = null;
        if (state.status === "running" || state.status === "starting") {
          if (code !== 0 && sig !== "SIGTERM") {
            this.metrics.crashes_detected += 1;
          }
          state.status = "stopped";
          state.startedAt = null;
          state.lastActiveAt = null;
          state.lastActiveMs = 0;
          this._appendLog(
            state,
            code === 0 || sig === "SIGTERM" ? "system" : "stderr",
            "lifecycle",
            `沙箱进程已退出（code=${code ?? "null"} sig=${sig ?? "none"}）`,
          );
          this._publish(state, "status", this.statusDto(project));
        }
      });

      const waitMs =
        displayCmd.includes("npm install") || displayCmd.includes("pip install") ? 45000 : 10000;
      const ready = await waitPortReady("127.0.0.1", port, waitMs);
      if (state.child !== child || child.exitCode !== null) {
        throw new Error("沙箱服务启动后提前退出，请查看实时日志");
      }
      state.previewReady = ready;
      state.status = "running";
      state.startedAt = nowIso();
      this._touch(state);
      const durationMs = Math.max(0, Date.now() - startedMs);
      this.metrics.starts_total += 1;
      this.metrics._start_ms_sum += durationMs;
      this.metrics._start_ms_count += 1;
      this.metrics.last_start_ms = durationMs;
      if (ready) this.metrics.ready_total += 1;
      this._appendLog(
        state,
        "system",
        "lifecycle",
        ready
          ? `沙箱已就绪（subprocess 驱动，代理端口 :${port}）`
          : `沙箱已启动（subprocess 驱动），等待应用监听端口 :${port}`,
      );
    } catch (err) {
      this.metrics.starts_total += 1;
      this.metrics.starts_failed += 1;
      state.status = "error";
      state.previewReady = false;
      state.errorMessage = err.message || "启动沙箱失败";
      this._appendLog(state, "stderr", "lifecycle", `沙箱启动失败：${state.errorMessage}`);
      if (err.status === 400) {
        this._publish(state, "status", this.statusDto(project));
        throw err;
      }
    }

    const dto = this.statusDto(project);
    this._publish(state, "status", dto);
    return dto;
  }

  _stopInternal(state, reason) {
    if (!state.child && state.status === "stopped") return;
    const child = state.child;
    state.child = null;
    state.previewReady = false;
    state.proxyPort = null;
    if (child) {
      killProcessGroup(child);
    }
    state.status = "stopped";
    state.startedAt = null;
    state.lastActiveAt = null;
    state.lastActiveMs = 0;
    this._appendLog(state, "system", "lifecycle", `沙箱已停止（${reason}，工作区文件已保留）`);
  }

  stop(project, reason = "用户手动停止") {
    const state = this._stateOf(project.id);
    this._stopInternal(state, reason);
    const dto = this.statusDto(project);
    this._publish(state, "status", dto);
    return dto;
  }

  async exec(project, { command, timeoutSec = null, source = "terminal" }) {
    const check = validateSandboxCommand(command);
    if (!check.ok) {
      throw Object.assign(new Error(check.reason), { status: 400 });
    }
    const state = this._stateOf(project.id);
    if (state.status !== "running" || !state.child || state.child.exitCode !== null) {
      await this.start(project);
      if (state.status !== "running") {
        throw Object.assign(new Error(state.errorMessage || "沙箱启动失败，无法执行命令"), {
          status: 503,
        });
      }
    } else {
      syncProjectFilesToDisk(project, state.wsDir);
    }

    state.activeExecs += 1;
    this._touch(state);
    const execId = crypto.randomBytes(5).toString("hex");
    const logSource = source === "agent" ? "agent" : "exec";
    const prefix = source === "agent" ? "[agent $]" : "$";
    this._appendLog(state, "system", logSource, `${prefix} ${command}`);

    const started = Date.now();
    const limitSec = Math.max(2, Math.min(120, Number(timeoutSec || this.execTimeoutSec)));
    const env = buildSafeEnv(state.proxyPort ? { PORT: String(state.proxyPort) } : {});

    try {
      const result = await new Promise((resolve) => {
        const child = spawn("/bin/sh", ["-c", command], {
          cwd: state.wsDir,
          env,
          detached: true,
          stdio: ["ignore", "pipe", "pipe"],
        });

        let outBuf = "";
        let errBuf = "";
        let timedOut = false;

        const wire = (streamObj, streamName, append) => {
          let carry = "";
          streamObj.on("data", (chunk) => {
            const s = chunk.toString("utf-8");
            append(s);
            carry += s;
            const lines = carry.split(/\r?\n/);
            carry = lines.pop() || "";
            for (const ln of lines) {
              this._appendLog(state, streamName, logSource, scrubOutput(ln, state.wsDir).text);
            }
          });
          streamObj.on("end", () => {
            if (carry.trim()) {
              this._appendLog(state, streamName, logSource, scrubOutput(carry, state.wsDir).text);
            }
          });
        };

        wire(child.stdout, "stdout", (s) => {
          outBuf += s;
        });
        wire(child.stderr, "stderr", (s) => {
          errBuf += s;
        });

        const timer = setTimeout(() => {
          timedOut = true;
          killProcessGroup(child);
        }, limitSec * 1000);

        child.once("close", (code) => {
          clearTimeout(timer);
          if (timedOut) {
            errBuf = `${errBuf ? `${errBuf}\n` : ""}命令执行超时（>${limitSec}s）`;
          }
          const outScrub = scrubOutput(outBuf.trimEnd(), state.wsDir);
          const errScrub = scrubOutput(errBuf.trimEnd(), state.wsDir);
          resolve({
            exitCode: timedOut ? 124 : code ?? -1,
            stdout: outScrub.text,
            stderr: errScrub.text,
            durationMs: Date.now() - started,
            timedOut,
            truncated: outScrub.truncated || errScrub.truncated,
          });
        });

        child.once("error", (err) => {
          clearTimeout(timer);
          resolve({
            exitCode: -1,
            stdout: "",
            stderr: err.message,
            durationMs: Date.now() - started,
            timedOut: false,
            truncated: false,
          });
        });
      });

      this._touch(state);
      this._appendLog(
        state,
        result.exitCode === 0 ? "system" : "stderr",
        logSource,
        `命令结束（exit=${result.exitCode} · ${result.durationMs}ms）`,
      );
      return {
        exec_id: execId,
        command,
        exit_code: result.exitCode,
        stdout: result.stdout,
        stderr: result.stderr,
        duration_ms: result.durationMs,
        timed_out: result.timedOut,
        truncated: result.truncated,
      };
    } finally {
      state.activeExecs = Math.max(0, state.activeExecs - 1);
    }
  }

  getLogs(pid) {
    return this._stateOf(pid).logs;
  }

  clearLogs(pid) {
    this._stateOf(pid).logs = [];
  }

  streamLogs(project, req, res) {
    const state = this._stateOf(project.id);
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    res.write(`event: status\ndata: ${JSON.stringify(this.statusDto(project))}\n\n`);
    for (const item of state.logs) {
      res.write(`event: log\ndata: ${JSON.stringify(item)}\n\n`);
    }
    state.subscribers.add(res);
    const keepalive = setInterval(() => {
      try {
        res.write(": keepalive\n\n");
      } catch {
        clearInterval(keepalive);
        state.subscribers.delete(res);
      }
    }, 15000);
    req.on("close", () => {
      clearInterval(keepalive);
      state.subscribers.delete(res);
    });
  }

  async reapIdleOnce() {
    const now = Date.now();
    const limitMs = this.idleTimeoutSec * 1000;
    for (const [, state] of this.states.entries()) {
      if (state.status !== "running" || state.activeExecs > 0) continue;
      if (state.lastActiveMs > 0 && now - state.lastActiveMs >= limitMs) {
        this._stopInternal(state, `空闲超时 ${this.idleTimeoutSec}s 自动休眠`);
        this.metrics.idle_reaps += 1;
      }
    }
  }

  shutdownAll() {
    clearInterval(this._reaper);
    for (const [, state] of this.states.entries()) {
      if (state.status !== "stopped" || state.child) {
        this._stopInternal(state, "服务关闭");
      }
    }
  }
}

export function proxyToSandbox({
  req,
  res,
  target,
  upstreamPath,
  project,
  injectHtml,
  cspSandbox,
}) {
  return new Promise((resolve) => {
    const fwdHeaders = { "accept-encoding": "identity" };
    for (const [k, v] of Object.entries(req.headers || {})) {
      const lk = k.toLowerCase();
      if (HOP_BY_HOP.has(lk) || lk === "accept-encoding") continue;
      if (v !== undefined) fwdHeaders[k] = v;
    }
    fwdHeaders.host = `${target.host}:${target.port}`;

    const methodUpper = (req.method || "GET").toUpperCase();
    const doUpstream = (method, allowHeadFallback) => {
      const upstreamReq = http.request(
        {
          hostname: target.host,
          port: target.port,
          method,
          path: upstreamPath,
          headers: fwdHeaders,
          timeout: 12000,
        },
        (upstreamRes) => {
          const chunks = [];
          upstreamRes.on("data", (c) => chunks.push(c));
          upstreamRes.on("end", () => {
            const upstreamStatus = upstreamRes.statusCode || 200;
            if (allowHeadFallback && method === "HEAD" && (upstreamStatus === 405 || upstreamStatus === 501)) {
              doUpstream("GET", false);
              return;
            }
            const rawBuf = Buffer.concat(chunks);
            const outHeaders = {};
            let contentType = "application/octet-stream";
            const managedHeaders = new Set([
              "access-control-allow-origin",
              "cache-control",
              "content-security-policy",
              "x-content-type-options",
              "x-atoms-preview-mode",
            ]);
            for (const [k, v] of Object.entries(upstreamRes.headers || {})) {
              const lk = k.toLowerCase();
              if (HOP_BY_HOP.has(lk) || managedHeaders.has(lk) || v === undefined) continue;
              if (lk === "content-type") {
                contentType = Array.isArray(v) ? v[0] : v;
                continue;
              }
              outHeaders[k] = v;
            }
            outHeaders["Access-Control-Allow-Origin"] = "*";
            const lowerKeys = new Set(Object.keys(outHeaders).map((k) => k.toLowerCase()));
            if (!lowerKeys.has("access-control-allow-methods")) {
              outHeaders["Access-Control-Allow-Methods"] = "GET, POST, PUT, PATCH, DELETE, OPTIONS";
            }
            if (!lowerKeys.has("access-control-allow-headers")) {
              outHeaders["Access-Control-Allow-Headers"] =
                "Content-Type, Authorization, X-Requested-With";
            }
            outHeaders["Cache-Control"] = "no-store";
            outHeaders["Content-Security-Policy"] = cspSandbox;
            outHeaders["X-Content-Type-Options"] = "nosniff";
            outHeaders["X-Atoms-Preview-Mode"] = "sandbox";

            if (methodUpper === "OPTIONS" && (upstreamStatus === 405 || upstreamStatus === 501)) {
              res.writeHead(204, outHeaders);
              res.end();
              resolve();
              return;
            }

            if (
              methodUpper === "GET" &&
              String(contentType).toLowerCase().startsWith("text/html")
            ) {
              const html = rawBuf.toString("utf-8");
              const isRoot = upstreamPath === "/" || upstreamPath.startsWith("/?") || upstreamPath.startsWith("/index.html");
              const injected = injectHtml(html, {
                slides: project.mode === "slides" && isRoot,
                storageData: project.previewStorage?.data || {},
              });
              const bodyBuf = Buffer.from(injected, "utf-8");
              outHeaders["Content-Type"] = "text/html; charset=utf-8";
              outHeaders["Content-Length"] = bodyBuf.length;
              res.writeHead(upstreamStatus, outHeaders);
              res.end(bodyBuf);
              resolve();
              return;
            }

            outHeaders["Content-Type"] = contentType;
            outHeaders["Content-Length"] = rawBuf.length;
            res.writeHead(upstreamStatus, outHeaders);
            res.end(methodUpper === "HEAD" ? undefined : rawBuf);
            resolve();
          });
        },
      );

      upstreamReq.on("error", (err) => {
        if (!res.headersSent) {
          const body = JSON.stringify({ detail: `无法连接到沙箱预览服务：${err.message}` });
          res.writeHead(502, {
            "Content-Type": "application/json; charset=utf-8",
            "Content-Length": Buffer.byteLength(body),
          });
          res.end(body);
        }
        resolve();
      });

      upstreamReq.on("timeout", () => {
        upstreamReq.destroy(new Error("upstream timeout"));
      });

      if (method === "GET" || method === "HEAD") {
        upstreamReq.end();
      } else {
        req.pipe(upstreamReq);
      }
    };

    doUpstream(methodUpper, true);
  });
}
