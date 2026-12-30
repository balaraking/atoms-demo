# Atoms Demo

免注册、开箱即用的**智能体应用构建器**：输入一句想法 → 智能体在工作区里写出真实文件 → 右侧沙箱预览实时“点亮” → 对话继续迭代、编辑源码、回滚版本、一键修复运行时错误，并支持 **Slides 幻灯片模式**与**可编辑 PPTX 导出**。

> 技术选型：Python/FastAPI 直连 `claude-agent-sdk` 的异步生成器（避免跨语言代理层）；
> 前后端之间走 AG-UI 协议事件流；Vue 3 + TypeScript + Tailwind CSS 构建双栏/三栏工作台。

## 核心能力

| 能力 | 说明 |
|---|---|
| **三种模式** | `Engineer`：Alex 单兵直出；`Team`：Mike 主控并动态调度 7 位专业子代理；`Slides`：专用幻灯片工作台，支持逐页缩略图导航与可编辑 PPTX 导出 |
| **8 位角色协作** | 主控 **Mike**（团队负责人）+ 7 位子代理：**Emma**（产品经理）、**Bob**（架构师）、**Alex**（工程师，唯一写文件执行者）、**David**（数据分析师）、**Sarah**（SEO 专家）、**Adrian**（广告专家）、**Iris**（深度研究员）；角色 Skill 以独立 Markdown 注入系统提示，零额外工具轮次、不污染用户工作区 |
| **真实工具调用与路径牢笼** | 智能体使用 `Read` / `Write` / `Edit` / `Glob` / `Grep` 操作工作区内的原生 ES Modules 多文件项目（零构建），并受 `PreToolUse` 路径牢笼保护 |
| **实时预览与断线续接** | `iframe sandbox` + CSP `sandbox`；文件变更防抖 500ms 自动刷新，预览探测通过后才挂载 `iframe` 防止写入中途出现 404 JSON；任务运行期间退出重进通过 `GET /api/projects/{id}/run/stream` 重放缓冲事件并实时续接流，异常断流自动退避重连，兜底 3s 轻量轮询 |
| **Slides 与可编辑 PPTX** | 左侧对话 + 中间 `IntersectionObserver` 懒加载缩略图栏（20+ 页流畅滚动）+ 右侧 16:9 舞台；支持**全屏演讲模式**（`←` / `→` / `空格` / `Esc`）、按页本地持久化的**演讲者备注**（随 PPTX 导出至 `notes`）、**单页定向优化**（“优化本页”）；纯前端通过 `pptxgenjs` 将 sanitized HTML/CSS 导出为可编辑 `.pptx`（不透明渐变底图采用 JPEG `0.88` 压缩，并渲染 `box-shadow` 与 `::before`/`::after` 装饰元素） |
| **项目管理与版本回滚** | 支持项目收藏、**重命名**（`PATCH /api/projects/{id}`）与**删除**（`DELETE /api/projects/{id}`，自动停止运行中任务并清理工作区与快照，SQLite 外键级联删除关联消息与版本）；每轮对话/手改自动快照（支持保留上限 GC），支持**只读预览与行级 Diff 对比**、回滚生成新版本 |
| **Editor / Terminal / Auto-Fix** | 编辑器支持行号滚动同步（非折行横向滚动防错位）、文件新建/重命名/删除；终端运行日志支持按事件类型（`全部`/`工具`/`错误`/`安全拦截`）与智能体筛选；预览运行时错误支持一键交回智能体做最小改动修复 |
| **BYOK 与 SSRF 防护** | 支持自带 Anthropic 协议兼容网关的 Base URL / Token / Model（仅存浏览器 `sessionStorage`，不消耗服务日预算）；配置弹窗内置**“测试连接”**按钮复用后端 `POST /api/gateway/probe` 探测，并默认对用户填写的 BYOK 地址启用 SSRF 防护 |
| **预置演示项目与作品克隆** | 首次启动自动导入预置演示项目；发现页与游戏/幻灯片入口支持预置作品一键克隆体验 |

## 快速开始

需要：Docker；一个 Anthropic 协议兼容的模型网关（`ANTHROPIC_BASE_URL` + `ANTHROPIC_AUTH_TOKEN`）。

```bash
cp .env.example .env                     # 根目录模板：填写 ANTHROPIC_BASE_URL、ANTHROPIC_AUTH_TOKEN，可选 ATOMS_MODELS
docker compose up -d --build             # 默认：内置 Python + Node，自动使用受限子进程沙箱
# docker compose --profile sandbox up -d --build   # 推荐：启用 Docker 兄弟容器隔离（自动构建 atoms-sandbox:local 双运行时镜像）
open http://localhost:8000
```

> 网关跑在**宿主机**上（本地代理/路由器）时，`ANTHROPIC_BASE_URL` 应填 `http://host.docker.internal:<端口>/…`
> 而非 `127.0.0.1`——容器里的回环地址是容器自己（否则会 ECONNREFUSED，CLI 需退避重试约 3 分钟才报错）。
> 首页横幅、`/api/health` 与 BYOK 弹窗均已给出此提示。

等价的 `docker run`（具名卷避免 bind mount 的属主问题）：

```bash
docker build -t atoms-demo .
docker run -d -p 8000:8000 -v atoms-data:/data --env-file .env atoms-demo
```

镜像包含 Python 运行时与 SDK 自带的 Claude Code CLI 二进制（构建期校验可执行性）；运行时镜像不含 Node 与前端源码。

如需把数据挂载到本机目录，可指定当前用户 uid：

```bash
mkdir -p data && docker run -d -p 8000:8000 \
  --user "$(id -u):$(id -g)" -v "$PWD/data:/data" --env-file .env atoms-demo
```

### 本地开发（热更新）

```bash
# 后端（:8000）
python3.11 -m venv .venv && .venv/bin/pip install -e '.[dev]'
# --timeout-keep-alive 75：避免 Safari 复用服务端 5s 默认超时已关闭的空闲连接（见 Dockerfile 注释）
.venv/bin/uvicorn app.main:create_app --factory --port 8000 --timeout-keep-alive 75

# 前端（任选其一，/api 与 /preview 自动代理到 :8000）
npm run dev                  # 根目录启动：http://localhost:3000
cd frontend && npm run dev   # frontend 目录直接启动：http://localhost:5173
```

### 公网访问

- 隧道必须**支持 SSE 且域名稳定**（如具名 Cloudflare Tunnel、frp），不要使用不支持 SSE 的 Quick Tunnel 或免费 ngrok。
- 容器内 `uvicorn` 已开启 `--proxy-headers`，置于反代之后日志仍保留真实客户端地址。

## 核心架构与一轮对话流程

```text
浏览器（Vue 3 SPA）
  │  POST /api/projects/{id}/chat        (SSE 实时流)
  │  GET  /api/projects/{id}/run/stream  (刷新/重进重放缓冲帧并实时续接)
  ▼
FastAPI（lifespan 优雅停机 + 按 IP 滑动窗口限流 + 预算熔断 + 单项目锁）
  │  后台 asyncio 任务（与 SSE 连接解耦）
  ▼
claude-agent-sdk query()
  ├─ Engineer 模式：Alex（Read/Write/Edit/Glob/Grep）
  ├─ Team 模式：Mike 主控（Agent 调度）→ Emma / Bob / Alex* / David / Sarah / Adrian / Iris
  ├─ Slides 模式：16:9 幻灯片专属提示词（*仅 Alex 持有写文件工具）
  └─ PreToolUse 路径牢笼（on_failure="block"）+ 宿主隔离 env（CLAUDE_CONFIG_DIR）
  │  StreamEvent / AssistantMessage / ResultMessage
  ▼
StreamAssembler ──▶ 语义事件 ──▶ AguiEncoder ──▶ AG-UI 帧
  │                                               │
  ├─ EventBus（内存缓冲 + 订阅广播）───────────────┘
  │                                               ▼
  └─ SQLite（FOREIGN KEY ON DELETE CASCADE）   前端同一个 dispatch()
       ├─ messages.events_json（合并连续增量）   实时流与历史回放共用
       ├─ versions（全量快照 + 保留上限 GC）
       └─ daily_usage（计费当量 token 预算）
  │
  ▼
GET /preview/{id}/…（独立 opaque origin 沙箱静态服务 + 错误探针注入）
  ├─ 普通工作台：PreviewPane 防抖刷新 + Auto-Fix 错误回传
  └─ 幻灯片工作台：SlideFrame 桥接通信 + 懒加载缩略图 + 演讲模式 + pptxgenjs 客户端导出
```

- **每轮一个新 session**：状态即文件。下一轮的上下文 = 文件树 + 最近对话 + 新消息，模式可随时切换。
- **断连不杀任务**：浏览器刷新或关闭后后台任务继续；重进页面通过 `GET /api/projects/{id}/run/stream` 续接缓冲与实时帧，若异常断流则退避重连，最多重试后降级到 3s 轻量轮询。
- **AG-UI 协议**：`RUN_STARTED` / `TEXT_MESSAGE_*` / `REASONING_*` / `TOOL_CALL_*` / `SUBAGENT_*` / `RUN_FINISHED`，私有语义（`files.changed`、`cage.denied`）走 `CUSTOM` 事件。帧格式经 `ag-ui-protocol` 模型对拍测试。

## 生成物契约：零构建

智能体只写 `index.html`（唯一入口）+ `styles/` + `src/`（原生 ES Modules）；第三方库通过 `importmap` 走 CDN；禁止 `package.json`、npm、构建步骤与 JSX。

理由：预览不需要构建沙箱即可即时渲染——文件落地即所见，评审无需等待 `npm install`。代价是无法直接生成需要打包器编译的工程；“执行沙箱”已预留 `ATOMS_ENABLE_BUILD` 开关位作为后续演进方向。

## 关键设计：安全、稳定性与成本

这是一个**无鉴权的公网演示服务**，用户输入直接驱动带文件工具的智能体，因此安全面与边界防护是重点：

| 风险 | 对策 |
|---|---|
| 智能体越界读取服务器文件或 Token | `PreToolUse` 钩子对 `Read`/`Write`/`Edit`/`Glob`/`Grep` 路径做解析后校验，越界即 `deny`，`on_failure="block"` |
| 模型调用危险工具 | `permission_mode="dontAsk"` + 显式 `allowed_tools`；`Bash`/`WebFetch`/`WebSearch` 移出工具面，Team 模式下仅 `Alex` 拥有写工具 |
| BYOK 网关探测 SSRF | `gateway.status(..., block_private=True)` 默认拒绝回环、私网、链路本地（如 `169.254.169.254`）、组播、保留、`host.docker.internal` 与 `*.local` 地址，DNS 单次解析并直连目标 IP；自托管调试可通过 `ATOMS_ALLOW_PRIVATE_GATEWAY_PROBE=1` 放开 |
| 生成页面攻击宿主应用 | `iframe sandbox` 不给 `allow-same-origin`；所有 `/preview` 响应附带 `Content-Security-Policy: sandbox …` 与 `nosniff`；PPTX 导出渲染使用严格无 `allow-scripts` 的 `iframe` 并剥离脚本/事件处理器 |
| 接口越界、超大文件与并发冲突 | `files.py` 与 `versions.py`（含 `restore()` 与只读预览）统一走 `resolve_in_workspace`；单文件读写限制 `ATOMS_MAX_FILE_BYTES`（默认 512KB，超限 413）；运行期间写/改名/删/回滚一律 409 |
| 数据膨胀与孤儿数据 | SQLite 启用 `FOREIGN KEY ... ON DELETE CASCADE`（含旧表平滑迁移）；删除项目同步停止任务并清理工作区与快照；快照按 `ATOMS_MAX_SNAPSHOTS` 自动 GC（默认 30 个） |
| 公网刷量与异常停机 | 按客户端 IP 滑动窗口限流（`ATOMS_RATE_LIMIT_RPM`，默认 120 RPM，跳过 `/api/health` 与静态预览）；全局并发闸（默认 2）+ `max_turns` + 日预算熔断；FastAPI `lifespan` 优雅停机取消活跃任务 |
| 凭证与路径外泄 | 每次运行独立 `CLAUDE_CONFIG_DIR`；出帧前抹除服务器绝对路径；BYOK 仅存浏览器 `sessionStorage`，不落服务端数据库 |

**预算口径**：按**计费当量 token** 计量：`input×1 + output×5 + cache-read×0.1 + cache-creation×1.25`。

**落库体积优化**：线上保持逐 token 流式体验，落库前合并同一消息连续增量，轮询走独立轻量状态接口。

**历史加载**：刷新项目时详情接口要下发全部历史消息。下发前 `history.compact_events` 裁掉界面用不到的内容（Write 的整份源码、Read 的整份返回，时间线只显示"工具 + 路径"一行；原始事件仍完整留在库里），响应开启 gzip；前端聊天区首屏只渲染最近的轮次，往上滑到接近顶部时自动补上更早的轮次，首屏的 DOM 规模与滚动距离不随历史增长。

## 配置

| 变量 | 默认 | 说明 |
|---|---|---|
| `ANTHROPIC_BASE_URL` / `ANTHROPIC_AUTH_TOKEN` | — | 服务端默认模型网关（必填；也可由用户在页面填写 BYOK） |
| `ATOMS_MODELS` | 空 | 模型下拉可选项，逗号分隔 |
| `ATOMS_DAILY_TOKEN_BUDGET` | `20000000` | 日预算（计费当量 token），次日自动恢复 |
| `ATOMS_MAX_TURNS` | `50` | 单轮最大 agentic 轮数 |
| `ATOMS_SEMAPHORE` | `2` | 全局并发运行数 |
| `ATOMS_RATE_LIMIT_RPM` | `120` | 按客户端 IP 每分钟 `/api/*` 限流阈值（`<=0` 关闭） |
| `ATOMS_MAX_FILE_BYTES` | `524288` | 单文件读写大小上限（字节，默认 512KB） |
| `ATOMS_MAX_SNAPSHOTS` | `30` | 单项目保留快照上限（超出自动清理最旧快照） |
| `ATOMS_ALLOW_PRIVATE_GATEWAY_PROBE` | `false` | 设为 `1` 时允许 BYOK 探测回环/私网地址（仅限可信自托管调试） |
| `ATOMS_DATA_DIR` | `./data` | 数据目录：SQLite、工作区、快照、CLI 配置 |
| `ATOMS_STATIC_DIR` | 自动探测 | 前端构建产物目录（不设则探测 `frontend/dist` 与 `/app/static`） |
| `ATOMS_ENABLE_BUILD` | 未启用 | 预留：执行沙箱增量 |

## 已知取舍与安全说明

- **定时任务页面（`ScheduledTasksView`）**：当前为**本地规划草稿**，仅保存在浏览器 `localStorage`，暂未接入后端 Cron/队列调度器，不会按时间自动触发执行；界面已通过标签与横幅明确标注。
- **账户鉴权、多租户与 Atoms Cloud**：为聚焦核心构建链路，未引入登录注册、远端数据库/对象存储与一键 Publish；公网演示以限流 + 并发闸 + 日预算熔断兜底。
- **传递依赖审计说明**：`pptxgenjs@4.0.0` 间接依赖 `image-size`（存在一条针对 JXL/HEIF/ICNS 文件头解析的高危 npm audit 告警）。本项目导出链路仅向 `pptxgenjs` 传入纯前端 `<canvas>` 生成的 PNG/JPEG data URL，不解析用户上传的任意二进制图片格式，该路径在当前实现中不可达；后续升级 `pptxgenjs` 时可一并消除。
- **执行沙箱与凭证代理化**：当前零构建契约与 CLI 子进程环境注入是演示稳定性与工程复杂度的务实取舍；后续优先演进方向为隔离构建沙箱与进程外网关 Token 代理注入。

## 项目结构

```text
.github/workflows/ci.yml   CI 门禁：pytest + vitest + vue-tsc + vite build + docker build
.env.example               根目录环境变量模板
backend/app/
  main.py                  FastAPI 装配、lifespan 优雅停机、限流中间件、/api/gateway/probe
  chat.py                  chat SSE / run/stream 重连 / stop
  gateway.py               网关探测与 SSRF 防护
  projects.py              项目 CRUD（含重命名/删除）、版本预览与回滚、ZIP 导出
  files.py                 文件读写/重命名/删除与单文件上限校验
  versions.py              快照、安全恢复、只读预览、保留上限 GC
  presets.py               预置作品同步与失败回滚克隆
  preview.py               沙箱静态服务 + 错误探针 + Slides 桥接脚本
  db.py                    SQLite 初始化与外键级联迁移
  agent/
    runner.py stream.py agui.py cage.py options.py personas.py
    skills/*.md            8 位角色独立 Skill Prompt（含 _shared_contract 与 slides）
backend/tests/             pytest 测试集
frontend/src/
  views/                   Home / Workbench / SlidesWorkbench
  components/              ChatPanel / EditorPane / TerminalPane / VersionsPane / ApiConfigModal / ScheduledTasksView / ProjectGrid / ProjectsView
  composables/             useProjectRun（响应式 pid 切换防串数据）/ usePreviewReload
  slides/                  pptxLayout / exportPptx（JPEG 压缩 + 阴影 + 伪元素 + 备注）/ messages
```

## 测试与 CI

```bash
.venv/bin/pytest -q                          # 后端单元测试
npm --prefix frontend test                   # 前端 Vitest 单元测试
npm --prefix frontend run lint               # vue-tsc 类型检查
npm --prefix frontend run build              # Vite 生产构建
```

仓库已配置 `.github/workflows/ci.yml`，在 Push / PR 时自动执行上述后端测试、前端测试、类型检查、前端构建与 Docker 镜像构建冒烟验证。
