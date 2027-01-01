import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";

import {
  NodeSandboxManager,
  buildSafeEnv,
  detectRuntimeSpec,
  proxyToSandbox,
  validateSandboxCommand,
} from "./sandbox-runtime.mjs";

test("buildSafeEnv strips sensitive host secrets", () => {
  const env = buildSafeEnv(
    { PORT: "4173", ANTHROPIC_AUTH_TOKEN: "bad", SAFE_FLAG: "1" },
    {
      PATH: "/usr/bin:/bin",
      ANTHROPIC_AUTH_TOKEN: "sk-host",
      OPENAI_API_KEY: "sk-openai",
    },
  );
  assert.equal(env.PORT, "4173");
  assert.equal(env.SAFE_FLAG, "1");
  assert.equal(env.ANTHROPIC_AUTH_TOKEN, undefined);
  assert.equal(env.OPENAI_API_KEY, undefined);
});

test("validateSandboxCommand blocks escapes and allows safe workspace commands", () => {
  assert.equal(validateSandboxCommand("sudo ls").ok, false);
  assert.equal(validateSandboxCommand("cat /proc/self/environ").ok, false);
  assert.equal(validateSandboxCommand("docker ps").ok, false);
  assert.equal(validateSandboxCommand("pkill -f server.py").ok, false);
  assert.equal(validateSandboxCommand("kill -15 123").ok, false);
  assert.equal(
    validateSandboxCommand("python3 -c \"import os; os.listdir('/proc')\"").ok,
    false,
  );
  assert.equal(validateSandboxCommand("ls -la").ok, true);
  assert.equal(validateSandboxCommand("node -v").ok, true);
});

test("detectRuntimeSpec detects static, node, and python projects with auto-install", () => {
  const staticSpec = detectRuntimeSpec(new Map([["index.html", "<h1>hi</h1>"]]));
  assert.equal(staticSpec.kind, "static");

  const nodeSpec = detectRuntimeSpec(
    new Map([
      [
        "package.json",
        JSON.stringify({
          dependencies: { express: "^4.21.0" },
          scripts: { dev: "vite", build: "vite build" },
        }),
      ],
    ]),
  );
  assert.equal(nodeSpec.kind, "node");
  assert.ok(nodeSpec.startCommand.includes("npm install --no-audit --no-fund"));
  assert.ok(nodeSpec.startCommand.includes("npm run dev -- --host 127.0.0.1 --port 4173"));

  const backendNodeSpec = detectRuntimeSpec(
    new Map([
      [
        "backend/package.json",
        JSON.stringify({
          dependencies: { express: "^4.21.0" },
          scripts: { start: "node server.mjs" },
        }),
      ],
      ["frontend/index.html", "<h1>hi</h1>"],
    ]),
  );
  assert.equal(backendNodeSpec.kind, "node");
  assert.ok(backendNodeSpec.startCommand.startsWith("cd backend &&"));

  const pySpec = detectRuntimeSpec(
    new Map([
      ["server.py", "print('ok')"],
      ["requirements.txt", "flask==3.1.0\n"],
    ]),
  );
  assert.equal(pySpec.kind, "python");
  assert.ok(pySpec.startCommand.includes("--target ./.pylibs -r requirements.txt"));
});

test("NodeSandboxManager starts isolated server, executes commands, and stops cleanly", async () => {
  const mgr = new NodeSandboxManager();
  const project = {
    id: "unit-sbx-test",
    mode: "engineer",
    files: new Map([["index.html", "<!doctype html><html><body><h1>Sandbox Works</h1></body></html>"]]),
    previewStorage: { data: {}, updated_at: 0 },
  };
  try {
    const started = await mgr.start(project);
    assert.equal(started.status, "running");
    assert.equal(started.preview_ready, true);
    assert.ok(started.preview_port > 0);

    const execRes = await mgr.exec(project, { command: "ls -1 && echo OK_FROM_SANDBOX" });
    assert.equal(execRes.exit_code, 0);
    assert.ok(execRes.stdout.includes("index.html"));
    assert.ok(execRes.stdout.includes("OK_FROM_SANDBOX"));

    const stopped = mgr.stop(project, "unit test done");
    assert.equal(stopped.status, "stopped");
    assert.equal(stopped.preview_ready, false);
    assert.ok(project.files.has("index.html"));
  } finally {
    mgr.shutdownAll();
  }
});

test("proxyToSandbox falls back from HEAD to GET when upstream returns 501", async () => {
  const upstream = http.createServer((req, res) => {
    if (req.method === "HEAD") {
      res.writeHead(501, { "Content-Type": "text/plain" });
      res.end();
      return;
    }
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end("<!doctype html><html><title>工单系统</title><body>ok</body></html>");
  });
  await new Promise((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  const upstreamPort = upstream.address().port;

  const proxy = http.createServer((req, res) => {
    void proxyToSandbox({
      req,
      res,
      target: { host: "127.0.0.1", port: upstreamPort },
      upstreamPath: "/",
      project: { id: "p1", mode: "engineer", previewStorage: { data: {} } },
      injectHtml: (html) => html,
      cspSandbox: "default-src 'self'",
    });
  });
  await new Promise((resolve) => proxy.listen(0, "127.0.0.1", resolve));
  const proxyPort = proxy.address().port;

  try {
    const headRes = await fetch(`http://127.0.0.1:${proxyPort}/`, { method: "HEAD" });
    assert.equal(headRes.status, 200);
    assert.match(headRes.headers.get("content-type") || "", /text\/html/i);
    assert.equal(await headRes.text(), "");
  } finally {
    await new Promise((resolve) => proxy.close(resolve));
    await new Promise((resolve) => upstream.close(resolve));
  }
});

test("detectRuntimeSpec hashes dependencies so newly added packages reinstall on restart", () => {
  const specA = detectRuntimeSpec(
    new Map([
      [
        "package.json",
        JSON.stringify({
          name: "a",
          dependencies: { express: "^4.21.0" },
          scripts: { start: "node server.js" },
        }),
      ],
    ]),
  );
  const specB = detectRuntimeSpec(
    new Map([
      [
        "package.json",
        JSON.stringify({
          name: "a",
          dependencies: { express: "^4.21.0", cors: "^2.8.5" },
          scripts: { start: "node server.js" },
        }),
      ],
    ]),
  );
  assert.ok(specA.startCommand.includes(".atoms-deps-hash"));
  assert.notEqual(specA.startCommand, specB.startCommand);
  assert.equal(validateSandboxCommand(specB.startCommand).ok, true);
});

test("NodeSandboxManager enforces maxConcurrent via LRU eviction and tracks metrics", async () => {
  const mgr = new NodeSandboxManager({ maxConcurrent: 2, idleTimeoutSec: 600 });
  const makeProj = (id) => ({
    id,
    mode: "engineer",
    files: new Map([["index.html", `<!doctype html><html><body><h1>${id}</h1></body></html>`]]),
    previewStorage: { data: {}, updated_at: 0 },
  });
  const p1 = makeProj("lru-p1");
  const p2 = makeProj("lru-p2");
  const p3 = makeProj("lru-p3");
  try {
    await mgr.start(p1);
    await new Promise((r) => setTimeout(r, 30));
    await mgr.start(p2);
    await new Promise((r) => setTimeout(r, 30));
    mgr.touch(p1.id);
    await new Promise((r) => setTimeout(r, 30));
    await mgr.start(p3);

    assert.equal(mgr.statusDto(p1).status, "running");
    assert.equal(mgr.statusDto(p2).status, "stopped");
    assert.equal(mgr.statusDto(p3).status, "running");

    const metrics = mgr.getMetrics();
    assert.equal(metrics.active, 2);
    assert.equal(metrics.max_concurrent, 2);
    assert.equal(metrics.lru_evictions, 1);
    assert.equal(metrics.starts_total, 3);
    assert.equal(metrics.ready_total, 3);
  } finally {
    mgr.shutdownAll();
  }
});
