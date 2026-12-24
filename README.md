# Atoms Demo

免注册、开箱即用的**智能体应用构建器**：输入一句想法 → 智能体在工作区里写出真实文件 → 右侧沙箱预览实时"点亮" → 对话继续迭代、回滚版本、一键修复运行时错误。

> 一句话概括技术选型：Python/FastAPI 直连 `claude-agent-sdk` 的异步生成器（避免跨语言代理层）；
> 前后端之间走 AG-UI 协议事件流；Vue 3 生态轻量，配合 AI 编码工具快速交付双栏工作台。

## 它能做什么

| 能力 | 说明 |
|---|---|
| **两种模式** | `Engineer`：Alex 单兵直出；`Team`：Mike 主控，产品经理 Emma → 架构师 Bob → 工程师 Alex 流水线，消息带角色徽章 |
| **真实工具调用** | 智能体用 Read/Write/Edit/Glob/Grep 在工作区里写真实的多文件项目（原生 ES Modules，零构建） |
| **实时预览** | `iframe sandbox` + CSP `sandbox`；文件每落地一个，预览自动刷新（防抖 500ms）；桌面/手机视口切换 |
| **版本与回滚** | 每轮对话/手改自动快照；回滚即新版本，历史不丢 |
| **Editor** | 浏览文件树、直接改代码、保存为新版本 |
| **Terminal** | 结构化的 Agent 运行日志：工具调用、文件更新、角色阶段、牢笼拦截、每轮 token/耗时；刷新后由落库事件完整回放 |
| **AI Auto-Fix** | 捕获预览里的运行时报错 → 交回智能体做最小改动修复 → 新版本 |
| **BYOK** | 自带 Anthropic 协议兼容网关的 Base URL / Token / Model（只存浏览器 `sessionStorage`） |
| **预置演示项目** | 首次启动自动导入开箱即跑的成品，评审 10 秒就能点看各面板 |

## 快速开始

需要：Docker；一个 Anthropic 协议兼容的模型网关（`ANTHROPIC_BASE_URL` + `ANTHROPIC_AUTH_TOKEN`）。

```bash
cp backend/.env.example backend/.env     # 填 ANTHROPIC_BASE_URL、ANTHROPIC_AUTH_TOKEN，可选 ATOMS_MODELS
docker compose up -d --build             # 或见下方的 docker run
open http://localhost:8000
```

> 网关跑在**宿主机**上（本地代理/路由器）时，`ANTHROPIC_BASE_URL` 要写 `http://host.docker.internal:<端口>/…`
> 而不是 `127.0.0.1`——容器里的回环地址是容器自己（实测会得到 ECONNREFUSED，而 CLI 要退避重试约 3 分钟才报错）。
> 首页横幅与 `/api/health` 会直接给出这个提示。

等价的 `docker run`（具名卷避免 bind mount 的属主问题）：

```bash
docker build -t atoms-demo .
docker run -d -p 8000:8000 -v atoms-data:/data --env-file backend/.env atoms-demo
```

镜像约 870MB，其中约 350MB 是 SDK 自带的 Claude Code CLI 二进制（构建期会校验它可在镜像内执行并打印版本号）；
运行时镜像不含 Node 与源码。

想把数据放在本机目录（便于查看）时，让容器以你的 uid 运行：

```bash
mkdir -p data && docker run -d -p 8000:8000 \
  --user "$(id -u):$(id -g)" -v "$PWD/data:/data" --env-file backend/.env atoms-demo
```

### 本地开发（热更新）

```bash
python3.11 -m venv .venv && .venv/bin/pip install -e '.[dev]'
.venv/bin/uvicorn app.main:create_app --factory --port 8000        # 后端 :8000
cd frontend && npm install && npm run dev                            # 前端 :5173（/api、/preview 代理到 :8000）
```

后端凭证从环境变量或 `backend/.env` 读取。

### 公网访问

应用本身与部署平台无关。作者采用"本机运行 + 内网穿透"（省去平台注册与迁移）：

- 隧道必须**支持 SSE 且域名稳定**：具名 Cloudflare Tunnel、frp 等均可；不要用 Cloudflare Quick Tunnel（官方不支持 SSE 且域名每次变化）与免费 ngrok（拦截页 + 断流）。
- 本机即生产：`caffeinate -d` 防睡眠，`docker compose` 的 `restart: unless-stopped` 负责自动拉起。
- 容器内 uvicorn 已开启 `--proxy-headers`，置于反代之后日志仍显示真实客户端地址。

## 一轮对话发生了什么

```
浏览器 ──POST /api/projects/{id}/chat──▶ FastAPI
                                        │  后台 asyncio 任务（与 SSE 连接解耦）
                                        ▼
                              claude-agent-sdk query()
                              cwd = 工作区；dontAsk + 工具白名单；
                              PreToolUse 路径牢笼；宿主隔离 env
                                        │ StreamEvent / AssistantMessage / ResultMessage
                                        ▼
                       StreamAssembler ──▶ 语义事件 ──▶ AguiEncoder ──▶ AG-UI 帧
                                        │                                   │
                             EventBus（缓冲 + 订阅）                     ▼
                                        │                        SSE `data: {json}`
                                        ▼                                   │
                        SQLite：消息行（events_json）                  浏览器同一个 dispatch()
                        版本快照 / 日预算                                （实时流与历史回放共用）
                                        │
                                        ▼
                          GET /preview/{id}/…（沙箱静态服务） ◀── files.changed 防抖刷新
```

- **每轮一个新 session**：状态即文件。下一轮的上下文 = 文件树 + 最近对话 + 新消息，模式可随时切换。
- **断连不杀 agent**：浏览器刷新/关闭后任务继续；前端 3 秒轮询运行状态，结束后拉取并回放。
- **AG-UI 协议**：`RUN_STARTED` / `TEXT_MESSAGE_*` / `REASONING_*` / `TOOL_CALL_*` / `SUBAGENT_*` / `RUN_FINISHED`，私有语义（`files.changed`、`cage.denied`）走 `CUSTOM` 事件。帧经 `ag-ui-protocol` 模型对拍测试。

## 生成物契约：零构建

智能体只写 `index.html`（唯一入口）+ `styles/` + `src/`（原生 ES Modules）；第三方库通过 `importmap` 走 CDN；禁止 `package.json`、npm、构建步骤、JSX。

理由：预览不需要构建沙箱就能即时渲染——文件一落地就能看到，评审不用等 `npm install`；6–8 小时的时间盒里这是稳定性最高的选择。代价是无法生成需要打包的项目；"执行沙箱"列为第一优先级的后续演进。

## 关键设计：安全与成本

这是一个**无鉴权的公网服务**，用户输入会直接驱动一个带文件工具的智能体，所以安全面是设计的重点：

| 风险 | 对策 |
|---|---|
| 智能体读到服务器文件、环境里的网关 Token | `cwd` 不是牢笼——`PreToolUse` 钩子对 Read/Write/Edit/Glob/Grep 的路径（含 Glob 的 `pattern`）做解析后校验，越界即 `deny`，且钩子 `on_failure="block"`（钩子异常默认拒绝）。真机验证：拒绝原因会回传给模型，内容未泄漏 |
| 模型调用任意工具 | `permission_mode="dontAsk"` + 显式 `allowed_tools`（Engineer 模式不含子代理工具）；`Bash/WebFetch/WebSearch` 直接移出工具面 |
| 继承宿主 Claude Code 配置/凭据 | 每次运行设置 `CLAUDE_CONFIG_DIR`（指向数据目录内的绝对路径）、禁用 auto memory 与非必要网络流量、移除内置子代理 |
| 生成页面攻击宿主应用 | `iframe sandbox` 不给 `allow-same-origin`（独立 opaque origin）；**所有**预览响应带 `Content-Security-Policy: sandbox …` 与 `nosniff`（HTML、SVG 直接打开同样被隔离）；`Access-Control-Allow-Origin: *`（否则沙箱内 ES module 无法加载） |
| 预览/REST 接口被用来穿越读文件 | 预览路由与文件接口统一走同一个路径校验（防穿越/符号链接）；预览另拒绝点开头路径；运行期间 REST 写入与回滚一律 409 |
| 公网刷量 | 全局并发闸（`asyncio.Semaphore`，默认 2）+ 每轮 `max_turns` + 日预算熔断（"演示暂停"）；自带 Key 的请求不占用服务额度 |
| 日志外泄服务器路径 | 出帧前把本机绝对路径抹成相对形式；凭证从不进事件流与数据库 |
| 误杀并发的另一个项目 | Stop 的兜底 `SIGKILL` 只针对 cwd 落在本项目工作区内的子进程 |

**网关预检**：发起对话前先对网关做一次 TCP 连通性探测（3 秒，BYOK 探测的是自带地址），不可达时立即返回明确原因，不让用户盯着"运行中"等 CLI 退避重试。

**预算口径**：SDK 报告的 `total_cost_usd` 是客户端按内置价格表的估算，经网关使用非 Claude 命名的模型时不可信。因此日预算按**计费当量 token** 计量：`input×1 + output×5 + cache-read×0.1 + cache-creation×1.25`（实测一轮构建中约 94% 是单价约 1/10 的 cache-read，按原样计数会高估一个数量级）。

**落库体积**：线上一轮曾产生 34135 帧 / 3.9MB（97% 是逐 token 的思维流增量）。线上保持逐 token 的打字机效果，落库前把同一消息的连续增量合并，轮询走独立的轻量状态接口。

## 配置

| 变量 | 默认 | 说明 |
|---|---|---|
| `ANTHROPIC_BASE_URL` / `ANTHROPIC_AUTH_TOKEN` | — | 模型网关（必填） |
| `ATOMS_MODELS` | 空 | 模型下拉可选项，逗号分隔（只列网关实际支持的） |
| `ATOMS_DAILY_TOKEN_BUDGET` | `20000000` | 日预算（计费当量 token），次日自动恢复 |
| `ATOMS_MAX_TURNS` | `50` | 单轮最大 agentic 轮数 |
| `ATOMS_SEMAPHORE` | `2` | 全局并发运行数 |
| `ATOMS_DATA_DIR` | `./data` | 数据目录：SQLite、工作区、快照、CLI 配置 |
| `ATOMS_STATIC_DIR` | 自动探测 | 前端构建产物目录（不设则探测 `frontend/dist` 与 `/app/static`） |
| `ATOMS_ENABLE_BUILD` | 未启用 | 预留：执行沙箱增量（未实现，见下） |

## 没有做的（及原因）

- **注册/登录/权限分享、积分钱包、支付**：非核心流程，公网演示以日预算 + 并发闸兜底。
- **Atoms Cloud（远端数据库/对象存储/边缘函数）**：独立平台级工程量，放进来只会拖垮主流程。
- **一键 Publish、可视化点选改元素、多模态上传**：同样砍掉以保核心链路的完成度。
- **生成应用的持久化后端**：沙箱内不可用 `localStorage`（契约要求 try/catch + 内存降级），数据不落盘。
- **多模型"竞赛模式"**：未实现。

## 如果继续投入：优先级

1. **执行沙箱**：放开 `package.json`，预览前在隔离环境里 `npm install && build`，再静态服务 `dist/`。设计已留出开关位（`ATOMS_ENABLE_BUILD`），镜像需加装 Node；需要在演示稳定与首屏等待（10–60s、取决于网络）之间做取舍。
2. **凭证不进智能体环境**：目前 Token 在 CLI 子进程环境里、靠路径牢笼保护；更彻底的做法是把网关 Token 放到智能体环境之外的代理层注入。
3. **精简版 Atoms Cloud**：给生成应用一个带项目级隔离的键值存储 API，让游戏/工具类应用能存档。
4. **模板与"创作同款"**：从预置项目派生新项目。
5. **模型竞赛模式**：同一需求多模型并行生成，择优。

## 实测参考

在默认模型下，一轮"做一个贪吃蛇小游戏"：约 12 分钟、10 个文件、SDK 估算成本数美元量级。不同模型的耗时与成本差异很大——给评审使用前，建议在 `ATOMS_MODELS` 里配置并选用更快的模型。

## 排障

| 现象 | 原因与处理 |
|---|---|
| 首页横幅"智能体对话暂不可用"、对话立刻返回"模型网关不可达" | `ANTHROPIC_BASE_URL` 未配置/不可达。容器内访问宿主机上的网关要用 `host.docker.internal` |
| 对话返回"模型网关可达"但很快报认证/权限错误 | 网关拒绝了凭证：检查 `ANTHROPIC_AUTH_TOKEN`；部分本地代理只接受宿主机上发起的请求 |
| 首页横幅"演示暂停"（`/api/health` 的 `budget.exhausted`） | 当日 token 预算用完，次日自动恢复；或调高 `ATOMS_DAILY_TOKEN_BUDGET` / 在页面里填自己的网关 Key |
| 对话返回"忙碌" | 并发已达 `ATOMS_SEMAPHORE`（默认 2），等一轮结束 |
| 长任务中刷新页面 | 不影响任务；页面每 3 秒轮询运行状态，结束后自动回放 |
| `/api/health` 里 `gateway.reachable=false` 但 `ok=true` | 应用本身正常，只是模型网关不可达；预置项目仍可浏览 |
| BYOK 弹窗里留空 Token 保存不了 | 服务端要求 `base_url` 与 `token` 同时非空（空 token 绝不回落服务端凭证） |

## 项目结构

```
backend/app/
  main.py        FastAPI 装配：API 路由 + 预览 + 静态托管
  chat.py        chat SSE / stop：预算熔断、单项目锁、全局并发闸
  agent/
    runner.py    后台 turn：消费 query() → 帧总线 → 落库/快照/预算/取消
    stream.py    StreamAssembler：SDK 消息 → 语义事件
    agui.py      AguiEncoder：语义事件 → AG-UI 帧
    cage.py      PreToolUse 路径牢笼 + PostToolUse 文件追踪
    options.py   ClaudeAgentOptions 构造 + 提示组装
    personas.py   Mike / Emma / Bob / Alex
  preview.py     沙箱静态服务 + 错误探针注入
  files.py versions.py projects.py db.py seed.py
  gateway.py     网关可达性预检（对话前即时提示；/api/health 暴露）
backend/seed/     预置演示项目
frontend/src/    Vue 3 SPA：stores/agui.ts（事件分发器）+ 工作台各面板
```

## 测试

```bash
.venv/bin/pytest -q                       # 后端
cd frontend && npx vitest run             # 前端
.venv/bin/python scripts/spike_sdk.py     # 真机验证 SDK：网关 / 牢笼 / 配置隔离
```
