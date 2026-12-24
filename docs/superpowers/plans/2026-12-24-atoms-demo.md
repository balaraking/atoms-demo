# Atoms Demo Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 免注册的类 Atoms 智能体应用构建器：prompt → claude-agent-sdk 写真实文件 → AG-UI 事件流 → 沙箱 iframe 实时预览 → 版本/回滚/Auto-Fix，本地部署 + 内网穿透。

**Architecture:** Vue 3 SPA（FastAPI 托管构建产物）+ FastAPI 后端；每个项目一个工作区目录，agent 以 dontAsk+白名单+PreToolUse 路径牢笼在其中读写；`query()` 消费链 `StreamAssembler → 语义事件 → AguiEncoder → AG-UI 帧`，SSE 推给前端，同一批帧落库用于回放；turn 跑在后台 asyncio 任务里，与 SSE 连接解耦。

**Tech Stack:** Python 3.11 / FastAPI / claude-agent-sdk(钉版 ≥0.2.177) / sqlite3 / pytest；Vue 3 + Vite + TypeScript + Tailwind / vitest；Docker 单容器 + 内网穿透。

**Spec:** `docs/superpowers/specs/2026-12-24-atoms-demo-design.md`（本计划从它论证，执行者须同时读它）

## Global Constraints

- **钉版**：`claude-agent-sdk` ≥0.2.177，spike 定确切号后写死在 pyproject
- **凭证**：网关式 `ANTHROPIC_AUTH_TOKEN` + `ANTHROPIC_BASE_URL`；只进 env 与 gitignore 的 `.env`，**绝不落库、绝不进事件流/日志**（options.env 值一律 redact）
- **权限**：`permission_mode="dontAsk"` + 显式 `allowed_tools`（Team 含 `Agent`，Engineer 不含）；Glob/Grep 必须点名（macOS/Linux 默认缺失）；`disallowed_tools=["Bash","WebFetch","WebSearch"]` 直接移出工具面（省 turn/token，别让模型白试被拒）
- **隔离 env**（每次 query）：`CLAUDE_CONFIG_DIR=<data>/claude-config`、`CLAUDE_CODE_DISABLE_AUTO_MEMORY=1`、`CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`、`CLAUDE_AGENT_SDK_DISABLE_BUILTIN_AGENTS=1`
- **并发**：每项目单 turn 锁；全局 `asyncio.Semaphore(2)`
- **预算**：`ATOMS_DAILY_TOKEN_BUDGET`（token 计，真实）为主保险丝；`max_turns` 每轮
- **预览安全头**：`Access-Control-Allow-Origin: *`；index.html 加 `Content-Security-Policy: sandbox allow-scripts allow-forms allow-pointer-lock`；无尾斜杠 301；禁缓存
- **AG-UI 帧格式**：camelCase 字段 + `type` 值；每个 SSE data 帧一个事件；对拍测试用 `ag-ui-protocol` SDK
- **不拷贝 wormhole-agent-runner 源码**（公司私有、无 LICENSE）：模式照学、代码新写
- **公开仓库卫生**：笔试 PDF、`.idea/`、`atoms.iml`、`.env`、`data/` 不得入库
- 开发端口：后端 8000，Vite dev 5173（proxy `/api`、`/preview` → 8000）
- 数据目录：`ATOMS_DATA_DIR`（默认 `./data`），含 `atoms.db`、`workspaces/`、`snapshots/`、`claude-config/`
- 全部提交进 main（单人演示仓）；提交信息不加 attribution 之外的署名

## Review Focus

执行者按任务测试之外，这五类输入最容易咬人（每行测试已挂到所属任务）：

1. **agent 越界路径**（`/proc/self/environ`、`../../atoms.db`、绝对路径）→ 牢笼 deny 且进 Terminal 日志 → Task 3 `test_cage_denies_*`
2. **预览 URL 穿越与点目录**（`/preview/{pid}/../atoms.db`、`/preview/{pid}/.git/config`）→ 拒绝 → Task 6 `test_preview_*`
3. **turn 进行中浏览器刷新/断连** → agent 不被杀、事件照常落库、轮询可恢复 → Task 7 `test_chat_disconnect_run_continues`
4. **网关模型 USD 估算为 0/unknown** → 日 token 预算仍累计并熔断 → Task 7 `test_daily_token_budget_counts_unknown_cost`
5. **生成中途模块 404**（index.html 已写、src/app.js 未写）→ run.active 期间错误横幅静音 → Task 9 浏览器验收步骤

---

## 文件结构

```
atoms/
├── .gitignore  pyproject.toml  README.md  Dockerfile  Dockerfile 说明
├── data/                                  # 运行时（gitignore）
├── backend/
│   ├── .env                               # 网关凭证（用户自填，gitignore）
│   ├── seed/                              # 预置演示项目数据（入库）
│   ├── seed.py                            # 首次启动播种
│   ├── app/
│   │   ├── main.py        # FastAPI 装配、静态托管 dist、路由注册、启动播种
│   │   ├── config.py      # env 读取（全部配置项）
│   │   ├── db.py          # sqlite3 连接 + schema + tokens_of(usage)
│   │   ├── schemas.py     # ChatRequest/ByokConfig 等 pydantic 模型
│   │   ├── projects.py    # /api/projects CRUD
│   │   ├── files.py       # /api/projects/{id}/files 读写 + 文件树
│   │   ├── versions.py    # 快照/回滚/export zip
│   │   ├── preview.py     # /preview/{pid}/* 静态服务（安全头/注入）
│   │   ├── chat.py        # chat SSE + stop + run 状态
│   │   └── agent/
│   │       ├── agui.py    # AguiEncoder（重写）
│   │       ├── stream.py  # StreamAssembler（重写）
│   │       ├── cage.py    # 路径牢笼 + 文件追踪 HookMatcher
│   │       ├── options.py # ClaudeAgentOptions 构造 + build_prompt
│   │       ├── personas.py# Mike/Alex 系统提示 + AgentDefinition + 输出契约
│   │       └── runner.py  # 后台 turn 任务 + EventBus + 预算/落库/取消
│   └── tests/  test_agui.py test_stream.py test_cage.py test_options.py
│               test_db_crud.py test_preview.py test_chat.py
├── frontend/
│   ├── package.json vite.config.ts tailwind.config.js tsconfig.json
│   └── src/  main.ts App.vue router.ts api.ts types.ts sse.ts
│       └── stores/agui.ts                 # AG-UI 事件分发器
│       └── components/ ProjectGrid.vue NewProjectForm.vue ChatPanel.vue
│                       MessageBubble.vue PreviewPane.vue EditorPane.vue
│                       TerminalPane.vue VersionsPane.vue
└── scripts/spike_sdk.py                   # 一次性验证（throwaway，不 gitignore 留档）
```

`scripts/spike_sdk.py` 是唯一允许引用真实网关跑 SDK 的验证脚本（Task 0）。

---

### Task 0: 清场、后端骨架、SDK spike

**Files:** Create `.gitignore`、`pyproject.toml`、`backend/app/main.py`、`backend/app/config.py`、`scripts/spike_sdk.py`、`backend/.env`(占位)

**Interfaces:** Produces: `app.main:create_app() -> FastAPI`（含 `GET /api/health`）；`config.Settings` 单例（读全 Global Constraints 的 env）；`pyproject` 依赖钉版。

- [ ] **Step 1: 清场**——`git rm --cached` PDF/`.idea/`/`atoms.iml`（staged 未提交，直接移出暂存区）；写 `.gitignore`（`.venv/ .idea/ *.iml node_modules/ dist/ data/ backend/.env __pycache__/ *.pyc docs/*.pdf`）
- [ ] **Step 2: pyproject**——`[project]` deps: `fastapi`、`uvicorn[standard]`、`claude-agent-sdk>=0.2.177`、`ag-ui-protocol>=0.1.19`；dev: `pytest pytest-asyncio httpx`；`[tool.pytest.ini_options] asyncio_mode="auto"`。`pip install -e .[dev]` 装进 `.venv`（用 `.venv/bin/pip`）
- [ ] **Step 3: 骨架**——`config.py`：`Settings` dataclass 读 `ANTHROPIC_AUTH_TOKEN/ANTHROPIC_BASE_URL/ATOMS_MODELS/ATOMS_MAX_TURNS(50)/ATOMS_DAILY_TOKEN_BUDGET(2_000_000)/ATOMS_DATA_DIR(./data)/ATOMS_SEMAPHORE(2)`，并提供 `ensure_dirs()`（mkdir `data/`、`workspaces/`、`snapshots/`、`claude-config/`，启动与 spike 前调用）；`main.py`：`create_app()` 注册 `/api/health`（返回 `{"ok":true,"version":...}`），启动时 `ensure_dirs()` + `db.init()`（Task 5 前可先空实现返回 None）
- [ ] **Step 4: 验证**——`.venv/bin/uvicorn app.main:create_app --factory --port 8000` 后 `curl /api/health` 返回 200；`pytest` 空跑通过
- [ ] **Step 5: spike 脚本**——`scripts/spike_sdk.py`：用 Task 3 之前的简化白名单（dontAsk+allowed_tools 含 Glob/Grep/Agent）+ `cwd=./data/spike-ws` 跑一次真实 `query("在当前目录写一个 index.html：标题 hello"）`，打印每条消息类型与最终 result。同时真机验证两件事：①**PreToolUse 拒绝格式**——挂一个牢笼钩子，prompt 里要求读工作区外文件，确认 `{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":...}}` 生效；该 CLI 版本不认则回退 `{"decision":"block","reason":...}` 并记录结论 ②**`CLAUDE_CONFIG_DIR` 隔离生效**（子进程读不到宿主 `~/.claude`）。**凭证由用户自己创建 `backend/.env` 填入（不经过聊天）**；`.env` 未就绪则跳过本步、先做 Task 1，回头补跑
- [ ] **Step 6: spike 跑通后钉版**——把 `claude-agent-sdk==<跑通的确切版本>` 写死进 pyproject；记录 `claude --version`（SDK 自带 CLI）。跑不通（网络/网关问题）→ 报告用户并启用降级路径（设计 §16：直调 Anthropic API 手写循环，后续任务结构不变）
- [ ] **Step 7: Commit**——`git add -A && git commit -m "chore: 清场+后端骨架+SDK spike（钉版）"`

### Task 1: AG-UI 编码器（重写，对拍测试）

**Files:** Create `backend/app/agent/agui.py`、`backend/tests/test_agui.py`

**Interfaces:** Produces: `AguiEncoder(thread_id: str, run_id: str)`，`encode(semantic_type: str, payload: dict) -> list[dict]`；`new_id() -> str`。语义事件名集（runner/测试共用）：`task.started{mode,model}`、`agent.text.start{message_id,role}`、`agent.text.delta{message_id,delta}`、`agent.text.end{message_id}`、`agent.thinking.start{}`、`agent.thinking.delta{delta}`、`agent.thinking.end{}`、`agent.message{role,text}`、`tool.started{tool_use_id,tool_name,tool_input}`、`tool.completed{tool_use_id,is_error,content}`、`agent.result{subtype,result,usage}`、`files.changed{changed:list[str]}`、`stage{agent,stage}`、`usage.updated{usage}`、`task.completed{summary}`、`task.failed{error,code}`。

- [ ] **Step 1: 失败测试**——`test_agui.py` 用 `ag_ui.core` 的模型类对拍每个映射（样例）：`encode("tool.started", {...})` 首帧 `{"type":"TOOL_CALL_START","toolCallId":...,"toolCallName":...,"parentMessageId":...}` 能被 `ag_ui` SDK 解析；`files.changed` → `{"type":"CUSTOM","name":"files.changed","value":{"changed":[...]}}`；TEXT_MESSAGE_START 附带 `agent` 额外属性；RUN_FINISHED 带 `result`；未知语义 → CUSTOM 兜底。断言乱序防护：对未 START 的 message_id 发 delta，先合成 START
- [ ] **Step 2:** `pytest backend/tests/test_agui.py -v` → FAIL（模块不存在）
- [ ] **Step 3: 实现**——按公开规范重写（模式参照设计 §8/§9：messageId 状态、`last_message_id` 关联 `parentMessageId`、reasoning 消息 id 贯穿、未知事件落 CUSTOM）。纯函数、无 SDK 运行时依赖（对拍只在测试里 import）
- [ ] **Step 4:** `pytest backend/tests/test_agui.py -v` → PASS
- [ ] **Step 5: Commit**——`git commit -m "feat: AG-UI 编码器（对拍测试覆盖）"`

### Task 2: StreamAssembler（重写）

**Files:** Create `backend/app/agent/stream.py`、`backend/tests/test_stream.py`

**Interfaces:** Consumes: SDK 消息对象（用假 dataclass 测试）。Produces: `StreamAssembler.process(message: Any) -> list[tuple[str, dict]]`（语义事件，名集见 Task 1）。**subagent 归因**：内部维护 `tool_use_id -> subagent_name` 表——遇到 `Agent`/`Task` 的 ToolUseBlock 记 `block.id → input.subagent_type`；其后 `parent_tool_use_id` 命中的消息，其语义事件 payload 附 `agent: str`（主会话/未命中 → 不带该字段，前端按 mike 渲染）。不做此映射，Team 模式全部输出都会被当成 mike。

- [ ] **Step 1: 失败测试**——假 `StreamEvent`（`event` dict 字段）：`message_start→content_block_start(text)→content_block_delta(text_delta)×2→content_block_stop→message_stop` 产出 `agent.text.start/delta/delta/end`；thinking 块产出 `agent.thinking.*`；**快照去重**：流完文本后收到完整假 `AssistantMessage`（同文本）→ 只出 tool 事件不出文本；**乱序**：delta 无先前 start → 懒开块补 start；`message_stop` 兜底关闭未关块；SystemMessage/HookEventMessage → `[]`；**归因**：假 AssistantMessage 含 Agent ToolUseBlock(id=t1, input.subagent_type="alex") → 其后 parent_tool_use_id=t1 的 text/tool 事件 payload 带 `agent="alex"`，未归属的不带
- [ ] **Step 2:** FAIL 验证
- [ ] **Step 3: 实现**——逐 turn 状态机（message_id、`_open_blocks` 按 block index、`_streamed` 去重位）；AssistantMessage 处理放 `normalize` 辅助：TextBlock→agent.message、ThinkingBlock→thinking 三连、ToolUseBlock→tool.started、UserMessage 的 ToolResultBlock→tool.completed、ResultMessage→agent.result；归因表随 normalize 维护并写入事件 payload
- [ ] **Step 4:** PASS 验证
- [ ] **Step 5: Commit**

### Task 3: 路径牢笼 + 文件追踪钩子

**Files:** Create `backend/app/agent/cage.py`、`backend/tests/test_cage.py`

**Interfaces:** Produces: `resolve_in_workspace(root: Path, p: str) -> Path | None`（越界/空→None；Grep/Glob 无 path → root）；`build_path_cage(workspace: Path, on_deny: Callable[[str,str],None]) -> HookMatcher`（PreToolUse，matcher=`Read|Write|Edit|MultiEdit|Glob|Grep`，deny 返回 `{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":...}}`——新版格式，**Task 0 spike 真机验证**，不认则回退 `{"decision":"block","reason":...}`；`on_deny(tool,path)` 供 Terminal 留痕）；`build_file_tracker(publish: Callable[[list[str]], Awaitable[None]]) -> HookMatcher`（PostToolUse，matcher=`Write|Edit|MultiEdit`，取 `tool_input.file_path or .path`，回调 publish）。

- [ ] **Step 1: 失败测试**——`resolve_in_workspace`：合法相对 `src/app.js`→Path；`"../x"`、`"/etc/passwd"`、`"/proc/self/environ"`、`"..\\..\\x"`、符号链接目标出界（tmp_path 构造）→ None；Grep/Glob 无 path 参数（cwd 默认）→ 允许（返回 root）。**Glob 的 pattern 同样是越界面**：`pattern="../../**"`或以 `/` 开头 → cage deny（path=None 不放行越界 pattern）。钩子测试：假 hook_input dict 越界 → 返回 deny 决策且 `on_deny` 被调；合法 → `{}`；tracker：`file_path` 收集去重并异步 publish
- [ ] **Step 2:** FAIL
- [ ] **Step 3: 实现**——`Path(root)/p` 后 `resolve()`，`is_relative_to(root)` 判定；注意空/None path 的工具语义（Glob/Grep path 缺省=当前目录，合法）
- [ ] **Step 4:** PASS
- [ ] **Step 5: Commit**

### Task 4: options 构造 + personas

**Files:** Create `backend/app/agent/options.py`、`backend/app/agent/personas.py`、`backend/tests/test_options.py`

**Interfaces:** Produces: `build_options(mode: Literal["engineer","team"], model: str|None, byok: dict|None, workspace: Path) -> ClaudeAgentOptions`；`build_prompt(project_name: str, files: list[str], history: list[dict], message: str, bugfix: bool, error_context: dict|None) -> str`；`personas.py` 导出 `MIKE_PROMPT`、`ALEX_PROMPT`、`TEAM_AGENTS: dict[str, AgentDefinition]`、`BUGFIX_PROMPT_SUFFIX`。

- [ ] **Step 1: 失败测试**——`build_options("team",...)`：`allowed_tools` 含 Agent/Glob/Grep；`"engineer"` 不含 Agent；**`disallowed_tools==["Bash","WebFetch","WebSearch"]`**（直接移出工具面）；options.env 含四个隔离变量（CLAUDE_CONFIG_DIR 指向 data 下）；byok 提供时 env 的 `ANTHROPIC_AUTH_TOKEN`/`BASE_URL` 被**覆盖**为 byok 值、未提供时用 Settings 兜底；kwargs 按 dataclass 字段过滤（假 options 类只有部分字段也不炸）；`build_prompt`：包含文件树行、最近对话轮、用户消息原文；bugfix=True 时含错误上下文与 BUGFIX 提示
- [ ] **Step 2:** FAIL
- [ ] **Step 3: 实现**——personas 按 spec §9/§11 写：Mike=主控（固定流水线 emma→bob→alex→自检，等每个报告）、Alex=工程师人设+输出契约（spec §11 逐条：index.html 唯一入口/ESM/importmap CDN/禁 npm/发布级视觉/`localStorage try/catch 降级`/README.md）、emma=PM(Read,Glob)、bob=架构师(Read,Glob,Grep)、alex=工程师(Read,Write,Edit,Glob,Grep)；钩子挂接 Task 3 两个 HookMatcher；`CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=1`、`CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH=1` 进 env
- [ ] **Step 4:** PASS
- [ ] **Step 5: Commit**

### Task 5: 数据层 + CRUD + files + versions

**Files:** Create `backend/app/db.py`、`backend/app/schemas.py`、`backend/app/projects.py`、`backend/app/files.py`、`backend/app/versions.py`；Modify `backend/app/main.py`（注册路由+启动建库）；`backend/tests/test_db_crud.py`

**Interfaces:** Produces: `db.get_conn() -> sqlite3.Connection`（Row factory、WAL、`PRAGMA foreign_keys`、**`busy_timeout=5000`**——防后台 runner 写库与前端轮询撞 `database is locked`）；`db.new_project_id() -> str`（uuid4().hex[:12]）；`db.tokens_of(usage: dict) -> int`（求和 usage 中已知 token 字段，cost=unknown 也有效）；路由：`GET/POST /api/projects`（body=`{name?, mode, model}`，**无 first_message**——首条消息由前端发 chat，见 Task 8）、`GET /api/projects/{id}`（返回 `{project, messages, versions, files, run:{active:bool,turn_id|None}}`）、`GET /api/projects/{id}/files?path=`、`PUT /api/projects/{id}/files`、`POST /api/projects/{id}/versions/{seq}/restore`、`GET /api/projects/{id}/export`、`GET /api/models`（Settings.ATOMS_MODELS 逗号清单 + 默认项）；`versions.snapshot(project_id, source, summary) -> int`、`versions.restore(...) -> int`；工作区创建 `data/workspaces/{pid}/`。**`files.py` 的 GET/PUT 一律走 `resolve_in_workspace`（复用 Task 3）——REST 面不设牢笼等于公网直读/覆写任意路径（`?path=../../atoms.db`）**。

- [ ] **Step 1: 失败测试**——`test_db_crud.py`（tmp data dir）：建项目→列表含它；写文件→文件树含相对路径、点开头路径被排除；`PUT files` 后产生 `source="edit"` 快照且 seq 递增；restore(v1) 生成新行 `source="restore", summary="回滚至 v1"` 且当前生效=最大 seq；export 返回 zip（TestClient 流）。`GET /api/projects/{id}` 的 run 默认 `{active:false}`；**REST 牢笼**：`GET ?path=../../atoms.db` → 404、`PUT` 越界 path → 4xx
- [ ] **Step 2:** FAIL
- [ ] **Step 3: 实现**——schema 按 spec §6（三张表、versions UNIQUE(project_id,seq)）；快照=workspace 全量拷贝到 `data/snapshots/{pid}/v{seq}/`+manifest json（相对路径列表）；restore=拷回+新行；files 路由复用 `resolve_in_workspace`
- [ ] **Step 4:** PASS
- [ ] **Step 5: Commit**

### Task 6: 预览管线

**Files:** Create `backend/app/preview.py`；Modify `main.py`；`backend/tests/test_preview.py`

**Interfaces:** Consumes: Task 5 的 workspace 布局。Produces: `GET/HEAD /preview/{pid}/{path:path}` 静态服务。

- [ ] **Step 1: 失败测试**——`test_preview.py`（TestClient，tmp workspace 放 `index.html`+`src/app.js`+`secret.txt`）：响应头断言——所有响应 `Access-Control-Allow-Origin: *`；`index.html` 响应含 `Content-Security-Policy: sandbox allow-scripts allow-forms allow-pointer-lock` 且**紧跟 `<head[^>]*>` 之后**注入了错误钩子 `<script>`（含 `window.onerror` 与 `window.parent !== window` 守卫）；无 `<head>` 标签的 html → 钩子插在文档最前；`<HEAD>`大写/属性形式（`<head lang="x">`）也能命中（大小写不敏感正则）；`/preview/{pid}` 无斜杠 → 301 到带斜杠；`/preview/{pid}/../other.db` 与 `/.git/config` → 404；`.js`/`.css`/`.html` MIME 正确；`Cache-Control: no-store`
- [ ] **Step 2:** FAIL
- [ ] **Step 3: 实现**——路由内 `resolve_in_workspace`（复用 Task 3）校验；点开头路径拒绝；html 注入：大小写不敏感正则匹配 `<head[^>]*>`，**在其后插入**常量 `ERROR_HOOK_JS`（`window.parent !== window` 守卫 + `onerror/unhandledrejection` → `parent.postMessage({source:"atoms-preview",...},"*")`），无 `<head>` 则插文档最前——**不要 `</head>` 前插**（漏掉 head 靠前脚本的报错）；目录请求默认 index.html
- [ ] **Step 4:** PASS
- [ ] **Step 5: Commit**

### Task 7: chat 编排核心（后台任务 + SSE + stop + 预算）

**Files:** Create `backend/app/chat.py`、`backend/app/agent/runner.py`；Modify `main.py`；`backend/tests/test_chat.py`

**Interfaces:** Consumes: Task 1/2/3/4/5 全部接口；`query()` 通过 `runner` 内注入的 `query_fn` 可替换（测试用假异步生成器）。Produces: `POST /api/projects/{id}/chat`（body=schemas.ChatRequest：`message, mode="engineer", model=None, bugfix=False, error_context=None, byok=None`）→ SSE 流；`POST /api/projects/{id}/stop`；`EventBus`：`subscribe() -> asyncio.Queue`、`publish(frame: dict)`、`buffer: list[dict]`、`finished: asyncio.Event`；`runner.run_turn(project_id, turn_id, req, bus) -> None`。

**SSE 帧**：`data: {json.dumps(frame)}\n\n`；心跳 `: ping\n\n` 每 15s；订阅者在收到 `RUN_FINISHED`/`RUN_ERROR` 后收尾关闭。

- [ ] **Step 1: 失败测试**——`test_chat.py`（假 query_fn 产出流事件序列、含一次 Write 工具调用与 ResultMessage）：①`POST chat` 返回 200 + `text/event-stream`，帧序以 RUN_STARTED 开头、RUN_FINISHED 结尾，`TEXT_MESSAGE_*` 与 `TOOL_CALL_*` 帧可被 `ag_ui` SDK 解析；②user message 行在请求时即落库、assistant 行在结束时有 `events_json=帧列表`、`cost/duration/model`；③**断连不杀 agent**：订阅队列中途丢弃，run 继续，结束后 DB 有完整 events_json（Review Focus #3）；④`files.changed` CUSTOM 帧在 Write 工具后出现；⑤Agent 工具调用 → `stage` CUSTOM 帧；⑥`error_context+bugfix=True` → build_prompt 收到（mock 断言）；⑦并发第二请求 → 409； semaphore 满 → 忙碌 RUN_ERROR；⑧stop：取消后部分事件落库、无版本快照、run.active 归 false（Review Focus #3 附）；⑨**假 usage cost=0（unknown）时日 token 预算仍累计并熔断**（Review Focus #4）——把预算阈值调小，第二个请求返回"演示暂停"态；**byok 请求不受日预算限制也不消耗额度**（熔断后带 byok 的请求仍正常开跑——评审自带 key 不该吃我们服务器的 503）
- [ ] **Step 2:** FAIL
- [ ] **Step 3: 实现**——`chat.py`：锁检查→Semaphore try-acquire→建 bus/run 注册（内存 dict `{pid: RunState}`）→`asyncio.create_task(run_turn(...))`→`StreamingResponse`（订阅队列转发+心跳 task+finally 退订；**响应头 `Cache-Control: no-cache` + `X-Accel-Buffering: no`**——防隧道/反代把 SSE 攒成一坨）；`runner.py`：`run_turn` 组装 prompt/options→`async for msg in query_fn(...)`→StreamAssembler→AguiEncoder→bus.publish；牢笼 `on_deny` 转发为 Terminal 事件帧（CUSTOM `cage.denied`）；ResultMessage：`db.tokens_of(usage)` 累计日预算（DB 表 `daily_usage(day TEXT, tokens INT, PRIMARY KEY(day))` 原子 upsert，跨进程持久；**byok 请求跳过日预算检查也不计入额度**）→ 落库 assistant 行 → 非错误则 `versions.snapshot(source=generate|bugfix)` → RUN_FINISHED；finally：释放 run/semaphore/finished.set。取消路径：CancelledError → 有界 `aclose`（`asyncio.wait` 超时；SDK ≥0.2.111 自身已把子进程清理屏蔽了取消）→ 兜底 SIGKILL **仅限本项目的 CLI 子进程**：枚举本进程直接子进程并解析各自 cwd（Linux `/proc/{pid}/cwd`、macOS `lsof`），**cwd 落在本项目 workspace 内才杀**——绝不按 cmdline 含 claude 全杀（Semaphore(2) 下两项目并发，全杀必误杀邻居）→ 落库 canceled 行。错误 ResultMessage 在编码前拦截分类（蓝本纪律：429/529/5xx 在未流出内容前可重试一次）
- [ ] **Step 4:** PASS（含 ③⑨ 两个 Review Focus 测试）
- [ ] **Step 5: Commit**

### Task 8: 前端骨架 + SSE 解析 + 首页

**Files:** Create `frontend/`（Vite vue-ts 模板 + Tailwind）、`src/api.ts`、`src/types.ts`、`src/router.ts`、`src/App.vue`、`src/components/ProjectGrid.vue`、`NewProjectForm.vue`、`src/sse.ts` + `src/sse.test.ts`（vitest）

**Interfaces:** Consumes: Task 5 的 `/api/projects`。Produces: `api.ts: listProjects/createProject/getProject/api<T>()`；`sse.ts: parseSSEStream(response: Response) -> AsyncGenerator<dict>`（按 `\n\n` 分帧、忽略 `:` 注释行、取 `data:` JSON）；路由 `/`=首页、`/w/:pid`=工作台。

- [ ] **Step 1: 失败测试**——`sse.test.ts`：构造含心跳注释、多帧、跨 chunk 断裂的 ReadableStream → 逐帧 yield 正确 dict 序列
- [ ] **Step 2:** FAIL（vitest）
- [ ] **Step 3: 实现**——vite proxy（`/api`、`/preview` → `:8000`）；首页：项目卡片网格（名称/updated_at/mode 徽章）+ 新建表单（名称+Engineer/Team+模型下拉=`GET /api/models`+首条消息 textarea）→ `POST /api/projects {name?,mode,model}`（**API 不存首条消息**，避免库里挂一条待发消息、刷新误触发二次发送）→ 首条消息放前端 store（pinia）+ sessionStorage 待发键（防误刷新丢失）→ 跳工作台后立即 `POST /chat`，成功即清除待发键
- [ ] **Step 4: 浏览器验收**——dev 起前后端，首页可建项目并跳转（此时工作台可空壳）
- [ ] **Step 5: Commit**

### Task 9: AG-UI 分发器 + 工作台 Chat/Preview

**Files:** Create `src/stores/agui.ts`、`src/components/ChatPanel.vue`、`MessageBubble.vue`、`AgentBadge.vue`、`PreviewPane.vue`；Modify `App.vue` 工作台壳

**Interfaces:** Consumes: `sse.ts`、Task 7 的 SSE 协议。Produces: `useAgui()` store：`dispatch(frame: dict)`、响应式 `messages`（含 agent 归因/流式拼接）、`terminalEvents`、`filesChanged`、`runActive`、`errors: PreviewError[]`、`turnStats`；`sendChat(body)` 内部 fetch SSE 并 dispatch、支持"历史回放"（把 `events_json` 帧重放给同一 dispatch）。

- [ ] **Step 1: 实现**——ChatPanel：角色徽章四色（mike/emma/bob/alex，帧的 `agent` 额外属性或 parentMessageId 归因）、流式打字、REASONING 折叠块"思考中"；输入区含模式切换/模型选择/BYOK 弹窗（sessionStorage，字段=base_url/token/model）；`files.changed` → 500ms 防抖刷 iframe；`run.active` 轮询（3s，`GET /api/projects/{id}`，完成后拉 messages 回放）；Stop 按钮
- [ ] **Step 2: 实现**——PreviewPane：`iframe sandbox="allow-scripts allow-forms allow-pointer-lock"` src=`/preview/{pid}/`；视口切换（🖥/📱 width 切换）；手动刷新/新窗口打开/下载 zip（`GET export`）；`message` 事件监听（origin 校验忽略）收 `atoms-preview` 错误 → 横幅"⚠ N 个运行时错误 [AI Auto-Fix]"；**runActive 期间不收集错误**（Review Focus #5）
- [ ] **Step 3: 浏览器验收**——真跑一轮（网关）：输入"做个贪吃蛇"→ 流式文本+工具事件+预览点亮+结束统计；生成中途刷新页面 → 轮询恢复
- [ ] **Step 4: Commit**

### Task 10: Terminal + Versions + Editor 面板

**Files:** Create `TerminalPane.vue`、`VersionsPane.vue`、`EditorPane.vue`

**Interfaces:** Consumes: `useAgui()`、Task 5 路由。

- [ ] **Step 1: 实现**——Terminal：按帧渲染结构化日志（角色徽章/TOOL_CALL 名称+路径/cage.denied 红行/stage 变更），轮末 `turnStats`（tokens/耗时/USD 若有且标"估算"）；刷新后由 events_json 回放完整还原。Versions：列表（seq/来源/摘要/时间/当前生效标记）+ 回滚按钮（restore 后预览+文件树刷新）。Editor：文件树（GET files）+ 代码查看（textarea 或轻量高亮，builder 自选）+ 保存（PUT → 新版本 source=edit）→ 刷新预览
- [ ] **Step 2: 浏览器验收**——生成→改一句话→Versions 出现 v2→回滚 v1→预览还原；Editor 手改保存→新版本
- [ ] **Step 3: Commit**

### Task 11: 播种演示项目 + Auto-Fix 闭环

**Files:** Create `backend/seed.py`、`backend/seed/`；Modify `main.py`（启动播种：DB 空时导入）

**Interfaces:** Consumes: Task 5/7。Produces: `seed/` 含 1–2 个完整项目（workspace 文件 + messages/events_json + versions 快照，来自 Task 9/10 真实跑录的结果导出）。

- [ ] **Step 1: Auto-Fix 闭环**——错误横幅按钮 → `sendChat({message:"修复以下运行时错误", bugfix:true, error_context:errors})` → 修复轮结束 → 预览刷新；浏览器验收：故意让 seed 项目带一个报错页面（如引用不存在函数），点 Auto-Fix → agent 修复 → 错误消失 → 新版本
- [ ] **Step 2: 播种**——跑 1–2 个真实项目（贪吃蛇游戏 + 落地页），`seed.py export` 把 DB 行+workspace+快照导出到 `backend/seed/`；启动时 DB 空则 import。验收：清空 data 重启 → 首页即有可点开回放的成品项目。**只导出修复完成、开箱无报错的成品**（Auto-Fix 测试用的故意报错页留在本地 data，不入 seed/）
- [ ] **Step 3: Commit**

### Task 12: Docker + README + 公网冒烟

**Files:** Create `Dockerfile`、`README.md`；Modify pyproject（打包配置）

**Interfaces:** Consumes: 全部。Produces: 单容器（多阶段：node build 前端 → python:3.11-slim + dist + uvicorn）；`docker run -v ./data:/data -e ANTHROPIC_* …` 可跑。

- [ ] **Step 1: Dockerfile**——多阶段（node:20-alpine 构建前端 → python:3.11-slim 安装后端；**最终镜像不含 Node**，Task 13 执行沙箱需要时再调整镜像，两处注释对齐）；`claude --version` 构建期校验；非 root 用户跑 uvicorn（避开 IS_SANDBOX 分支）；Docker 装好后本地 `docker build && docker run -p 8000:8000` 冒烟
- [ ] **Step 2: README**——按 spec §17：实现思路与关键取舍（含安全设计：牢笼/沙箱头/隔离 env）、完成度清单、扩展优先级（①执行沙箱 ②Atoms Cloud 精简 ③竞赛模式 ④模板社区）、本地运行/Docker/隧道说明；**对外口径**（技术理由，不写个人偏好）
- [ ] **Step 3: 公网冒烟**——用户启动自有隧道（SSE 兼容：具名 CF Tunnel/frp，不用 Quick Tunnel/ngrok）+ `caffeinate -d`；从公网域名完整跑一轮长任务验证流不断；截图/记录
- [ ] **Step 4: 提交检查**——确认仓库无 PDF/.idea/.env/data；`git log` 干净
- [ ] **Step 5: Commit**

### Task 13: 增量（可砍）：执行沙箱 + 模板卡

**Files:** Modify `backend/app/preview.py`（构建分支）、`frontend` 首页

- [ ] **Step 1:** `ATOMS_ENABLE_BUILD=1` 时预览前检测 `package.json` → 子进程 `npm install --registry=<镜像> && npm run build` → 服务 `dist/`；每轮 turn 结束 rebuild；构建状态进 Terminal；容器镜像已有 Node
- [ ] **Step 2:** 首页空状态模板卡（3 张预设 prompt）
- [ ] **Step 3:** 验收 + Commit（砍掉 = 开关默认 0，README 照写）

---

## 时间盒对照（spec §15）

Task 0≈0.5h；1≈0.7h；2≈0.7h；3≈0.5h；4≈0.5h；5≈1h；6≈0.7h；7≈1.5h；8≈1h；9≈1.2h；10≈1h；11≈0.7h；12≈1h；13=剩余。累计核心（0–12）≈9.6h 的上界估计，按 spec §15 砍线执行：3→可降、4 打磨可降、13 第一砍。
