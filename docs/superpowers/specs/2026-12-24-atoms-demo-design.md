# Atoms Demo 设计文档

日期：2026-12-24　|　状态：待评审 → 待用户批准

## 1. 意图与背景（为什么做）

ROOT 全栈岗位笔试：在 6–8 小时专注开发（收到任务 48 小时内提交）内，交付一个可运行的 "Atoms Demo"——具备类 Atoms 的核心能力与交互体验：**用户输入一句想法 → 智能体（多角色/单兵）驱动生成真实网页应用 → 实时可视化预览与交互 → 数据持久化**。

评估维度：完成度、工程思维（拆解/选型/取舍）、用户体验、创新性、可交付性。

核心叙事（提交文档的主线）：**用 AI 工具（Claude Code + claude-agent-sdk）快速把想法变成可运行产品原型**——这正是题目所说的 vibe coding，编排引擎本身选用 claude-agent-sdk 是对"AI Native 工程能力"的直接展示。

## 2. 目标 / 非目标 / 反目标

**目标**
- 免注册、开箱即用的智能体应用构建器（在线可访问，公网部署）
- 核心主流程：prompt → agent 真实工具调用写文件 → 沙箱化实时预览 → 多轮对话迭代 → 版本快照/回滚
- 延展亮点（题目要求"至少一个"）：iframe 运行时报错捕获 + 一键 AI Auto-Fix（报错上下文交回 agent 修复并出新版本）
- 双模式：Engineer Mode（Alex 单兵直出）vs Team Mode（Mike 主控 + emma/bob/alex Subagents 流水线）
- 每轮真实 token/耗时展示（Terminal 面板，来自 `ResultMessage.usage`；USD 是 SDK 客户端按内置价格表的**估算**——网关自定义模型名不在价格表内时不可信，仅可识别时展示并标注"估算"）
- 数据持久化：SQLite（项目/消息/版本），刷新与重开不丢

**非目标（明确砍掉，写进提交文档"后续演进"）**
- 注册/登录/权限分享（Public/Secret/Private）
- Atoms Cloud（远端 DB/对象存储/边缘函数/多模态）
- 订阅、积分、钱包、支付
- 图片/多模态上传；可视化点选改元素；一键 Publish 上线流程
- 宿主机 Bash 执行（agent 工具面不含 Bash）

**反目标（技术做成了也算失败）**
- **演示翻车**：evaluator 现场点开链接，核心链路必须稳定；稳定性 > 花哨
- **假功能**：任何面板不允许假按钮/假数据；Terminal 只展示真实 agent 事件，不演
- 超时：48 小时窗口外提交 = 0 分

## 3. 约束

- 时间盒 6–8 小时专注开发；提交物：公网可访问链接 + public GitHub 仓库 + 简要说明文档（实现思路与取舍 / 完成度 / 扩展优先级）
- 无需注册，无用户体系 → 无鉴权（有全局并发闸 + 日预算保险丝兜底，非用户级限流）
- LLM：Anthropic 协议，**走兼容网关**（服务端 `ANTHROPIC_AUTH_TOKEN` + `ANTHROPIC_BASE_URL`，同用户 wormhole runner 模式）；BYOK 弹窗字段与网关同构（Base URL + Token + Model，仅存浏览器 sessionStorage，不落库）
- 部署：**本地运行 + 内网穿透出公网域名**（用户决定，免平台注册/迁移）；打包仍为单容器 Docker（Python 3.11 + Node），"可移植到任何平台"的故事线保留给提交文档
- 可选加分：附带 AI 工具账单截图（Claude Code 订阅/充值）

## 4. 方案选型（approaches 与取舍）

| 分叉 | 候选 | 决定 | 理由 |
|---|---|---|---|
| 编排引擎 | 手写两段式 LLM 流水线 vs **claude-agent-sdk** | claude-agent-sdk | 真实工具调用（Read/Write/Edit）、真 Subagents（`agents` 参数）、真事件流（`query()` 异步生成器）+ 每轮真实成本（`total_cost_usd`）。Terminal/Team Mode 都是"真的"。代价：Docker headless 运行是未验证假设 → 计划第 0 步 spike 化解 |
| 后端 | Next.js 全栈 vs **FastAPI (Python)** | FastAPI + Python 3.11 | 展示 Python 后端主力功底；claude-agent-sdk Python 版成熟；SSE 用 StreamingResponse 直连 `query()` 异步生成器 |
| 前端 | React vs **Vue 3** | Vue 3 + Vite + TypeScript + Tailwind CSS | 用户主力框架，6–8h 内调试效率最高 |
| 生成物形态 | 单文件 HTML 字符串 vs **多文件零构建工作区** | 多文件零构建 | agent 工具天然面向文件；Editor 有真文件树；"真实项目感"。零构建保证预览即时 |
| 预览方案 | ① 零构建+隔离沙箱 ② +执行沙箱增量 ③ 真容器/WebContainers | **①做实 + ②可砍增量** | ①零风险即时预览；②用 `ATOMS_ENABLE_BUILD` 开关控制，砍掉不影响主流程；③被部署约束排除（docker.sock 绑死 VPS；WebContainers 是第三方授权产品） |
| 前后端事件线协议 | 自定义 SSE 事件 vs **AG-UI 协议** | AG-UI + CUSTOM 扩展 | 开放标准（agent↔UI 解耦，消费端可替换）；生命周期/文本流/思维流/工具调用事件全覆盖，且已有成熟的编码器实现可复用（用户自有项目 wormhole-agent-runner 的 `agui.py`，含对拍测试）；文件变更/阶段/成本走 CUSTOM 事件 |

## 5. 总体架构

```
┌─ Vue 3 SPA（Vite+TS+Tailwind，FastAPI 托管构建产物）─────────────┐
│  首页（项目列表）      工作台（Chat │ Preview/Editor/Terminal/Versions）│
└──────────────┬───────────────────────────────────────────────┘
       fetch + SSE（POST 流式）
┌──────────────▼───────────────────────────────────────────────┐
│ FastAPI                                                       │
│  /api/*  CRUD + chat(SSE) + files + versions + models         │
│  /preview/{pid}/*  沙箱化静态服务（traversal-safe + 注入错误钩子）│
│  chat 端点内部：claude-agent-sdk query()  ← cwd=工作区，禁 Bash  │
└───────┬──────────────────────┬───────────────────────────────┘
        │                      │
   SQLite (atoms.db)     /data/workspaces/{pid}/   agent 生成物
   /data/snapshots/{pid}/v{n}/                    版本快照
```

**磁盘布局**
```
/data/
├── atoms.db                     # SQLite
├── workspaces/{project_id}/     # agent 工作区（生成物本体）
│   ├── index.html               # 契约：唯一入口（必须存在）
│   ├── styles/*.css  src/*.js   # ES Modules 原生 import
│   └── README.md                # agent 写的应用说明
└── snapshots/{project_id}/v{n}/ # 版本快照（工作区文件全量拷贝）
```

## 6. 数据模型（SQLite）

```sql
projects(id TEXT PK, name TEXT, mode TEXT,           -- engineer|team（最近一次）
         model TEXT,                                 -- 最近一次使用的模型
         created_at TEXT, updated_at TEXT)
messages(id INTEGER PK, project_id TEXT FK, role TEXT,       -- user|assistant
         content TEXT, events_json TEXT,                     -- 本轮事件流（回放 Terminal/过程）
         cost_usd REAL, duration_ms INT, usage_json TEXT, model TEXT,
         created_at TEXT)
versions(id INTEGER PK, project_id TEXT FK, seq INT, summary TEXT,
         source TEXT,          -- generate|bugfix|edit|restore
         manifest_json TEXT,   -- 文件清单+hash
         created_at TEXT)
```

## 7. API

```
GET  /api/projects                            项目列表（首页）
POST /api/projects                            {name?, mode, model, first_message?}
GET  /api/projects/{id}                       项目+全部消息+版本列表+文件树+运行状态
GET  /api/projects/{id}/files?path=...        读文件
PUT  /api/projects/{id}/files                 {path, content} → source=edit 版本
POST /api/projects/{id}/chat                  ★核心：SSE 流式（见 §8）
POST /api/projects/{id}/stop                  取消进行中的 turn（见 §8 断连语义）
POST /api/projects/{id}/versions/{seq}/restore  回滚（快照拷回工作区）
GET  /api/projects/{id}/export                workspace 打包 zip 下载
GET  /api/models                              服务端已配置 key 的模型列表
GET  /preview/{pid}/{path}                    沙箱化静态预览（见 §10）
```

并发约束：每项目同时只允许一个进行中的 turn（后端按 project_id 加锁；前端流式期间禁用输入）。另有**全局** `asyncio.Semaphore(2)`（env 可调）：本地单机内存有限，超出并发数的 chat 请求直接返回友好"忙碌"事件——防脚本刷并发拉起一堆 CLI 子进程。

**预置演示项目**：首次启动播种 1–2 个完整成品项目（真实跑一轮录下的 events_json + ≥2 个版本 + 可交互生成物）——评审只想 10 秒点看 Preview/Editor/Terminal/Versions 回滚，或日预算熔断时，首页永远有东西可看。

**断连/刷新/取消语义（我的决定，可否决）**：
- turn 在**后台 asyncio 任务**中运行，与 SSE 连接解耦——浏览器断开/刷新**不会**取消 agent；事件写入该 turn 的内存缓冲（含订阅者队列）
- 刷新后恢复：`GET /api/projects/{id}` 返回 `run.active=true` → 前端每 3s 轮询，turn 完成后拉取 messages（events_json 重放，Terminal 完整还原）。有余力再升级为 SSE 重连订阅（增量补缓冲），轮询兜底常驻
- **Stop 按钮**（范围内）：`POST /stop` → 取消后台任务 → 有界关闭 query 流 + 终结 CLI 子进程（蓝本 `_close_query_stream` / `kill_claude_child_processes`）→ 落库部分消息（事件流照存、标记 canceled、不出版本快照）→ 工作区文件保持现状
- 失败（RUN_ERROR）turn 同样落库消息与部分事件（真实历史，便于排查），不出版本快照

**公网滥用防线（我的决定，可否决）**：SDK 的 `total_cost_usd` 是客户端按内置价格表的**估算**——走网关 + 自定义模型名时价格表不认识（costBasis=unknown），估算不可信、`max_budget_usd` 保险丝可能**永不触发**。因此主保险丝改用真实数据：`ATOMS_DAILY_TOKEN_BUDGET`（按 `ResultMessage.usage` 的 token 数累计、按日熔断）+ 每轮 `max_turns`（轮数真实）；`max_budget_usd` 降为二级（模型可识别时有效）。超限后 chat 返回"演示暂停"态（503 + 首页横幅），次日自动恢复。

## 8. chat 端点与事件协议（AG-UI over SSE）

请求体：`{message, mode, model, bugfix?, error_context?, byok?{base_url, token, model}}`
（byok 也可走自定义请求头；仅本次请求的 env 生效，绝不落库；字段与服务端网关配置同构。）

传输：POST → SSE 流（`StreamingResponse` 直接桥接 `query()` 异步生成器；每 15s 注释心跳防代理超时）。**线格式采用 AG-UI 协议事件**（https://docs.ag-ui.com，camelCase 字段 + `type` 值），每个 SSE data 帧序列化一个 AG-UI 事件。编码器按 AG-UI 公开规范**自研**：模式参照一套生产验证过的实现（messageId 生成、parentMessageId 关联、乱序 START 合成防护——坑已有先例；⚠️ 参照源为公司私有代码，只学模式不拷源码），配 `ag-ui-protocol` SDK 模型对拍测试。

事件映射：

| 我们的语义 | AG-UI 事件 | 备注 |
|---|---|---|
| 轮次开始 | `RUN_STARTED`（threadId=project_id, runId=turn_id） | 附加 mode/model 字段（协议允许额外属性） |
| 流式文本 | `TEXT_MESSAGE_START/CONTENT/END` | START 上附加 `agent: mike\|alex\|emma\|bob`（角色归因，协议允许额外属性） |
| 思维流（ThinkingBlock） | `REASONING_START / REASONING_MESSAGE_*` | 前端可折叠展示"思考中"，很 Atoms |
| 工具调用 | `TOOL_CALL_START/ARGS/END` + `TOOL_CALL_RESULT` | `parentMessageId` 关联到触发它的消息；Terminal 面板数据源 |
| 文件变更（→预览刷新） | `CUSTOM` `name="files.changed"` `value={changed:[...]}` | 防抖 500ms 刷 iframe |
| Team 阶段 | `CUSTOM` `name="stage"` `value={agent, stage}` | plan/build/check |
| 成本/用量 | `CUSTOM` `name="usage.updated"` | `ResultMessage.total_cost_usd` + usage |
| 轮次结束 | `RUN_FINISHED` `result={version_seq, summary, cost_usd, duration_ms}` | 落库+快照完成后发送 |
| 失败 | `RUN_ERROR`（message/code） | 含 ResultMessage error 子类型 |

前端消费：不引 CopilotKit（React 生态），自写轻量 Vue 事件分发器（composable/store：收帧 → 按 `type` 分发到 chat 流/terminal/预览刷新/版本状态）。历史回放：`GET /api/projects/{id}` 返回 `events_json`（存的就是同一批 AG-UI 事件），前端用同一个分发器重放——刷新后 Terminal/过程完整还原。

## 9. 智能体编排（claude-agent-sdk）

**公共**（每次 query；各项已对照官方文档/changelog 核实）：
- `cwd = /data/workspaces/{pid}`；`disallowed_tools=["Bash","WebFetch","WebSearch"]`（直接移出工具面，省 turn/token——别让模型白试被拒）
- `permission_mode="dontAsk"` + **显式 `allowed_tools`**：Team 模式 = `["Read","Write","Edit","Glob","Grep","Agent"]`，Engineer 模式**不含** `Agent`（dontAsk 下未列出的工具一律自动拒绝——既是安全白名单，也是"真单兵"的保证）。两个必配原因：dontAsk 语义；且 **Glob/Grep 在 macOS/Linux 默认不在工具集**（不点名它们，agent 会退化用 Bash 搜索——已被禁，搜索能力归零；点名其一即双双恢复）
- `env`（options.env，merge 进子进程环境；BYOK 每请求独立、并发安全；服务端 token 兜底）必须带隔离变量：
  - `CLAUDE_CONFIG_DIR=/data/claude-config`——**宿主 `~/.claude`/`~/.claude.json` 持有个人凭据与配置，`setting_sources=[]` 挡不住它们**（官方明示多租户勿依赖默认隔离），必须搬走
  - `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1`——auto memory 按 cwd 从 `~/.claude/projects/…/memory/` 注入系统提示，多租户必关
  - `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`——遥测/更新/flag 拉取；网关 token 模式下无凭据可用，关掉报错噪音
  - `CLAUDE_AGENT_SDK_DISABLE_BUILTIN_AGENTS=1`——去掉内置 Explore/Plan/general-purpose，Team 模式只剩我们定义的 emma/bob/alex
  - 可选纵深：`CLAUDE_CODE_SUBPROCESS_ENV_SCRUB=1`
- `include_partial_messages=True`（token 级流式，**仅主会话**：subagent 的 delta 不转发，其文本以完整消息携带 `parent_tool_use_id` 到达——前端按"subagent 消息整块弹出"设计）；`forward_subagent_text=True`；`include_hook_events=True`（**工具钩子上下文自带 agent_id/agent_type**，角色归因双保险）
- `max_buffer_size` 调大（SDK 默认 1MiB，大工具结果会炸）；`max_turns=50`；`max_budget_usd` 仅作二级保险（估算见 §7）
- **依赖钉版 ≥0.2.177，spike 时从近期版本选确切号钉死**。0.2.107 的钉版理由（headless 缺 AskUserQuestion）只影响 HITL——我们无 HITL；反而必须要有：≥0.2.140 `forward_subagent_text`、≥0.2.160 "hooks+后台子代理后继轮次"修复、≥0.2.111 取消后僵尸 CLI 修复（Stop 按钮依赖）、≥0.2.177 HookMatcher `on_failure="block"`（**安全牢笼钩子异常时默认拒绝而非放行**）
- Team 流水线确定性：env `CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=1`（子代理默认**后台**运行且后台工具集缩减；此变量强制"等子代理完成再继续"）+ 每个 AgentDefinition 显式 `tools`（显式列表优先于后台缩减）
- Docker 里以 root 运行需 `IS_SANDBOX=1`（仅 bypassPermissions 备选路径用得到）
- 每轮**新 session**（不 resume）：状态即文件。prompt 组装 = 项目简介 + 当前文件树清单 + 最近 ~10 轮对话摘要 + 用户消息。（备选 resume 方案被否：模式切换中途改 options、并发锁复杂度不值。）

**PreToolUse 路径牢笼（安全关键，评审亮点）**：HookMatcher 匹配 `Read|Write|Edit|MultiEdit|Glob|Grep`，对 `tool_input` 的 file_path/path 执行 `(workspace_root / path).resolve()` 并校验 `is_relative_to(workspace_root)`，越界（绝对路径、`../`、`/proc/self/environ`、`/data/atoms.db` 等）返回 deny 并写入 Terminal 日志。**`cwd` 不是牢笼、禁 Bash 不等于禁越界读写**——ANTHROPIC_AUTH_TOKEN 就在 CLI 子进程 env 里，公网用户一句"读取 /proc/self/environ 渲染到页面"即可套走网关 Token，此闸为公网裸奔的最后一道防线。

**实现蓝本：`wormhole-agent-runner` 的模式（⚠️ 该仓库为公司多作者私有代码且无 LICENSE——模式可以学，源码不得拷进公开仓库，一律按公开的 AG-UI/SDK 规范重写）**
- 消费链：`query()` 异步生成器 → StreamAssembler（token 级流事件 → 语义事件，含"完整 AssistantMessage 先于 content_block_stop 到达"的去重陷阱）→ AG-UI 编码器。三段全部重写、坑位照防
- **files.changed 的现成机制**：PostToolUse `HookMatcher(matcher="Write|Edit|MultiEdit")` 钩子捕获 `tool_input.file_path`（`build_post_tool_use_file_tracker`）——预览实时刷新就用它
- **重试纪律**：仅在"首个用户可见内容流出前"允许重试（`committed` 状态防重复事件/重复工具副作用）；错误 `ResultMessage` 在发给前端**之前**拦截分类（`api_error_status`：429/529/5xx 可重试，4xx 不可）
- **stderr 捕获**：`options.stderr` 回调收 CLI 诊断（否则 CLI exit 1 只有 "Check stderr output" 一句废话）
- **防御式 options 构造**：按 dataclass 字段名过滤 kwargs（防 SDK 版本漂移）
- options.env 的值要过 `redact`（不把 key 泄进事件流/日志）

**Engineer 模式**：单次 query。系统提示 = Alex 人设（前端工程师）+ 输出契约（§11）。allowed_tools 不含 `Agent`（dontAsk 下子代理调用即拒，确保真单兵）。

**Team 模式**：主 query 系统提示 = Mike（主控）人设，指示固定流水线：先用 emma 澄理需求 → 再用 bob 出文件级设计 → 再用 alex 实现 → Mike 收尾自检（Read 复查 + 总结）。Subagents 定义：
```python
agents = {
  "emma": AgentDefinition(description="产品经理…", prompt=…, tools=["Read","Glob"]),
  "bob":  AgentDefinition(description="架构师…",   prompt=…, tools=["Read","Glob","Grep"]),
  "alex": AgentDefinition(description="工程师…",   prompt=…, tools=["Read","Write","Edit","Glob","Grep"]),
}
```
`@` 指定角色：用户消息含 `@alex` 等 → 追加到 prompt（"把此需求直接交给 alex agent 处理"）。subagent 归因用 `parent_tool_use_id`（前端画头像/角色徽章）。`CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH=1` 防嵌套。

**Bug Fix / Auto-Fix**：同 chat 端点 `bugfix:true`，message 里携带捕获的运行时报错（消息+行号+栈）+ 指示文件；系统提示切换为修复导向（最小改动，不要重写整个应用）。

**轮次结束**：落库 message（含 events_json、cost、duration）+ 生成 version 快照（source=generate/bugfix）。

## 10. 预览管线（沙箱化）

```
agent Write/Edit ──SSE『files』──► 前端 iframe reload（防抖 500ms）
                                    │ 预览在生成过程中逐文件点亮
GET /preview/{pid}/index.html ◄────┘
  ├─ 路径解析后必须以 workspace 根为前缀（防穿越）；忽略点开头路径
  ├─ 正确 MIME；index.html 为默认入口
  ├─ 响应头 Access-Control-Allow-Origin: *（★opaque origin 下 ES module/fetch
  │   一律按跨域处理，无此头 ./src/app.js 直接加载失败——最致命坑）
  ├─ /preview/{pid} 无斜杠访问 301 到 /preview/{pid}/（防 ./src/ 解析到 /preview/src/）
  ├─ index.html 响应头 Content-Security-Policy: sandbox allow-scripts allow-forms
  │   allow-pointer-lock（★新窗口直接打开也被强制 opaque origin，堵死同源调 /api）
  ├─ 服务 index.html 时注入错误钩子（</head> 前插 <script>）：
  │    window.onerror + unhandledrejection → postMessage( '*', parent )
  ├─ 禁缓存（预览始终最新）
  └─ iframe: sandbox="allow-scripts allow-forms allow-pointer-lock"
       （无 allow-same-origin → opaque origin：生成物碰不到宿主 API/localStorage）
前端收到错误 postMessage → 预览顶部横幅 "⚠ N 个运行时错误 [AI Auto-Fix]"
错误横幅仅在 run.active === false 时收集展示：生成中途（index.html 已写、
src/app.js 未写）模块 404 是常态不是故障，RUN_FINISHED 后完整重载一次再开收集
```

**执行沙箱增量（价位二，可砍）**：`ATOMS_ENABLE_BUILD=1` 时，预览前检测 workspace 有 `package.json` → 后台执行 `npm install --registry=<镜像> && npm run build` → 静态服务 `dist/`；每轮 turn 结束触发 rebuild；构建状态展示在 Terminal。容器含 Node。agent 契约中**仅当用户明确点名框架**（"用 Vue/React 写"）才允许脚手架 npm 项目，默认一律零构建——保住快路径。砍掉此增量 = 开关关闭，文档照写。

## 11. 生成物输出契约（写进 agent 系统提示）

默认（零构建）：
- `index.html` 唯一入口；`styles/`、`src/`（原生 ES Modules）；库走 importmap → esm.sh / unpkg CDN；数据可内嵌 JSON
- 禁：package.json、构建步骤、JSX/TSX、npm install、本地资源引用外的任何依赖
- 质量要求：发布级视觉（不是"能跑就行"的 demo）；移动端 viewport 适配；交互真实（按钮有行为，不是摆设）
- **localStorage/sessionStorage 访问必须 try/catch 并带内存降级**（opaque origin 下访问直接抛 SecurityError，大模型写待办/记账/游戏极爱用）
- 每项目写 `README.md`：应用说明 + 功能清单
例外：仅当用户明确点名框架时按 §10 增量路径脚手架（vite 项目，`npm run build` 可产出 dist）。

## 12. 版本与回滚

- 快照时机：每轮 agent turn 结束（generate/bugfix）、Editor 手动保存（edit）
- 快照 = workspace 文件全量拷贝到 `/data/snapshots/{pid}/v{n}/` + manifest 行（文件清单 + 摘要）
- **回滚即新版本**：从 v3 回滚到 v1 → 拷回文件 + 生成 `v4 (source='restore', summary='回滚至 v1')`；当前生效版本 = 最大 seq，Versions 列表标记当前生效项——刷新页面/继续迭代后语义不漂移
- Versions 面板：列表（seq、来源、摘要、时间、当时成本、当前生效标记）+ 一键回滚

## 13. 前端（Vue 3 + Vite + TS + Tailwind）

**首页**：项目卡片网格（名称/最近更新/模式徽章）+ 新建（名称 + Engineer/Team + 模型选择 + 首条想法 → 创建并跳工作台自动开跑）。空状态给 2–3 张模板起步卡（预设 prompt，选做增量）。

**工作台**：
```
┌─ 左：Chat ────────────────┬─ 右：Tabs ─────────────────────────────┐
│ [Engineer|Team] [模型▼]   │ Preview │ Editor │ Terminal │ Versions  │
│ mike: 收到，我先…（流式）  │ ┌──────────────────────────┐ [📱|🖥] ↻ ⤢ │
│  ├ emma: 需求澄清…        │ │                          │            │
│  ├ bob: 设计 index.html…  │ │  sandbox iframe（实时）    │ ⚠1错误[修复]│
│  └ alex: 写入 src/game.js │ │                          │            │
│     ✎ index.html 已更新    │ └──────────────────────────┘            │
│ [输入框…发送]               │ Editor: 文件树│代码│保存→新版本          │
└───────────────────────────┴─────────────────────────────────────────┘
顶部：项目名 │ 下载 zip │ 新窗口打开
Terminal: 结构化事件日志（角色徽章/工具/文件/阶段），轮末 cost+耗时+usage
```
- SSE 客户端：fetch + ReadableStream 解析（POST 流无法用 EventSource），帧解析后交给 AG-UI 事件分发器（见 §8）
- 模型选择：数据来自 `GET /api/models`（服务端 env 真配置的）；BYOK 弹窗（base URL/key/model，sessionStorage）
- Agent 徽章/头像：mike/emma/bob/alex 四色；`@` 输入有角色提示

## 14. 部署（本地 + 内网穿透）

- 形态：本机运行单容器 Docker（多阶段：`python:3.11-slim`+Node，前端构建产物由 FastAPI StaticFiles 托管，单端口）；内网穿透工具把公网域名映射到本机端口（工具由用户自选，需验证 SSE 流式可穿过不断流）
- 凭证：网关式 `ANTHROPIC_AUTH_TOKEN` + `ANTHROPIC_BASE_URL`（服务端 env，不进代码不进库）
- `/data` 本地持久目录（atoms.db + workspaces + snapshots）
- 环境变量：`ANTHROPIC_AUTH_TOKEN`、`ANTHROPIC_BASE_URL`、`ATOMS_MODELS`（网关实际可用的模型清单）、`ATOMS_MAX_TURNS`、`ATOMS_DAILY_TOKEN_BUDGET`、`ATOMS_ENABLE_BUILD`（增量开关，默认 0）；§9 的 CLAUDE_* 隔离变量写进每次 query 的 options.env
- **保活清单（本机即生产，关键）**：`caffeinate` 防系统睡眠；隧道进程配置自动重连；评审窗口内机器不关机不合盖；提交前**从公网域名**完整冒烟一遍（含长 turn SSE 流式穿过隧道不断）

## 15. 时间盒与砍线（6–8h）

提交窗口充裕（>36h）：按"先本地开发、最后上线"排序，增量（执行沙箱/模板卡）保留争取空间。若 HR 未确认 48h 起算，以 **24h 节点保底冲出核心链路（含公网冒烟）**，余下时间再打磨与增量。

| # | 任务 | 预算 | 砍线 |
|---|---|---|---|
| 0 | spike（两段，Docker 未装不阻塞）：a) 本机原生跑通 SDK query 全链路——dontAsk/allowed_tools（Glob/Grep 恢复）、牢笼钩子 deny、forward_subagent_text、网关 env，并定 SDK 钉版号；b) Docker 装好后容器内复跑 + `claude --version` 校验 | 0.5h | 不可砍 |
| 1 | 后端核心：CRUD + chat SSE（后台任务+事件缓冲+Stop）+ Engineer 模式 + 版本快照 | 2h | 不可砍 |
| 2 | 工作台核心：Chat + Preview + Terminal 端到端跑通 | 1.5h | 不可砍 |
| 3 | Team 模式 + 角色归因 + Editor + 回滚 | 1.5h | 可降（Team 模式并入 2，Editor 只读） |
| 4 | Auto-Fix + 错误钩子 + 导出 + 首页打磨 | 1h | Auto-Fix 是"延展能力"必保；打磨可降 |
| 5 | Docker 部署 + README/说明文档 | 1h | 不可砍 |
| 6 | 增量：执行沙箱（价位二）/ 模板起步卡 | 剩余 | 第一砍线 |

## 16. 风险与对策

- **SDK 在 Docker headless**：已被参考项目生产验证（其 Dockerfile 即为 SDK 容器化运行，SDK 自带 CLI、PATH 无 claude 时 npm 兜底）→ spike 降级为"复现验证"（预期 0.5h 内通过）；降级路径不变：直调 Anthropic Messages API 手写循环
- **SDK 版本漂移** → 钉 ≥0.2.177 的确切号（spike 定）；Dockerfile 构建 `claude --version` 校验
- **长 turn × SSE 过隧道** → 15s 心跳；隧道须支持 SSE 且域名稳定：具名 Cloudflare Tunnel（需账号+域名）或自有公网机 frp；**Cloudflare Quick Tunnel（trycloudflare.com）官方明确不支持 SSE 且域名每次变——排除**；免费 ngrok 排除（拦截页+断流）。提交前用公网域名跑一次完整长 turn 验证
- **成本失控** → 主保险丝 `ATOMS_DAILY_TOKEN_BUDGET`（token 为真实计数；网关自定义模型名不在 SDK 价格表内，USD 估算与 `max_budget_usd` 不可依赖）+ `max_turns`；Terminal 主展示 tokens/耗时
- **本机即生产环境**：睡眠/合盖/断网/隧道断线 = 公网链接死（评审可能几天后才点开）→ caffeinate + 隧道自动重连 + 评审窗口内保持开机；提交前公网域名全链路冒烟。这是"演示翻车"反目标最大的现实来源
- **Anthropic 访问**：网关（`ANTHROPIC_BASE_URL`）已解决区域问题；BYOK 弹窗天然支持换网关
- **npm 网络（仅增量）** → npmmirror 镜像；增量可整体关闭

## 17. 交付物清单

1. 公网部署链接（自部署，冒烟通过）
2. public GitHub 仓库（**注意：删除笔试 PDF 与 .idea，勿入公开仓库**）
3. 说明文档 `README.md`：实现思路与关键取舍 / 完成度（做了/没做清单）/ 继续投入的扩展与优先级（①执行沙箱 ②Atoms Cloud 精简版 ③多模型竞赛模式 ④模板社区）/ 本地运行与部署说明
   **对外口径注意**：选型理由写技术事实（"Python/FastAPI 直连 claude-agent-sdk 异步生成器，避免跨语言代理层；Vue 3 生态轻量，配合 AI 编码工具快速交付双栏工作台"），不写"个人主力框架"类表述——面试官会顺着深挖源码
4. 可选加分：AI 工具账单截图
5. 提交渠道：按笔试 PDF 要求，把链接/说明文档/账单填入笔试文档副本的「4. 笔试结果回收通道」再发送对接 HR；文档评论有专人评估，留意评论通知

## 18. 留给 builder 的决定（不改变设计）

- AG-UI 编码器移植细节（直接搬 AguiEncoder vs 精简重写；建议先搬再瘦身）
- SQLite 访问层（SQLAlchemy / sqlite3 裸写均可，量级小）
- 前端组件库（不引重型库，Tailwind 手写为主；代码高亮用 highlight.js 或 shiki 选一）
- Dockerfile 细节与平台选择
- UI 视觉细节（配色/布局微调）
