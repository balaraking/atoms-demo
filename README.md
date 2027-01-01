# Atoms Demo

免注册、开箱即用的**智能体应用构建器**：输入一句想法 → 智能体在工作区写出真实前后端文件 → 自动选择**静态预览**或**独立执行沙箱**实时“点亮” → 支持多轮对话迭代、源码编辑、控制台日志/终端、版本回滚、运行时错误一键修复，以及 **Slides 幻灯片模式**与**可编辑 PPTX 导出**。

> **技术栈**：Python / FastAPI 直连 `claude-agent-sdk` · AG-UI 协议事件流 · Vue 3 + TypeScript + Tailwind CSS · SQLite · Docker 兄弟容器 / 受限子进程双驱动沙箱。

## 目录

- [核心能力](#核心能力)
- [快速开始](#快速开始)
- [核心架构与一轮对话流程](#核心架构与一轮对话流程)
- [双轨生成物契约](#双轨生成物契约)
- [独立执行沙箱设计](#独立执行沙箱设计)
- [安全、稳定性与成本](#安全稳定性与成本)
- [环境变量配置](#环境变量配置)
- [项目结构](#项目结构)
- [测试与 CI](#测试与-ci)
- [已知取舍与后续演进](#已知取舍与后续演进)

---

## 核心能力

| 模块 | 说明 |
|---|---|
| **三种协作模式** | `Engineer`（Alex 单兵直出）；`Team`（Mike 主控动态调度 7 位专业子代理）；`Slides`（16:9 幻灯片工作台，支持演讲模式与 PPTX 导出） |
| **8 位角色协作** | 主控 **Mike**（负责人）+ **Emma**（产品）、**Bob**（架构）、**Alex**（工程师，唯一写文件/执行工具者）、**David**（数据）、**Sarah**（SEO）、**Adrian**（广告）、**Iris**（研究）；角色 Skill 以独立 Markdown 注入系统提示 |
| **双轨执行与实时预览** | 纯静态项目走 `/preview/{id}/` 零延迟直出；带后端、数据库或构建链的全栈项目自动拉起**独立执行沙箱**，通过 `/sandbox-preview/{id}/` 反向代理预览；顶部地址胶囊动态显示真实前端页面标题 |
| **沙箱控制台与自检** | 智能体可通过受控 `sandbox_exec` 工具安装依赖、语法检查与冒烟测试；工作台**控制台**页签仅在沙箱/动态项目出现（带运行圆点与轻提示），提供 SSE 实时日志、交互终端与启停重启 |
| **断线续接与版本管理** | 任务与 SSE 解耦，刷新/重进经 `GET /api/projects/{id}/run/stream` 重放并续接；支持项目重命名/删除/收藏、自动快照与 GC、只读预览、行级 Diff 与回滚 |
| **Slides 与可编辑 PPTX** | `IntersectionObserver` 懒加载缩略图、全屏演讲模式（`←` / `→` / `空格` / `Esc`）、按页演讲者备注，以及客户端 `pptxgenjs` 导出（JPEG 压缩渐变底图、阴影与伪元素） |
| **Editor / Auto-Fix / BYOK** | 源码编辑器（行号同步、文件增删改名）；运行时错误一键回传智能体最小改动修复；支持自带兼容 Anthropic 协议的网关（仅存浏览器 `sessionStorage`，内置 SSRF 防护与连接测试） |

---

## 快速开始

前置条件：Docker；一个兼容 Anthropic 协议的模型网关（`ANTHROPIC_BASE_URL` + `ANTHROPIC_AUTH_TOKEN`）。

### 1. Docker 部署

```bash
cp .env.example backend/.env              # 填写 ANTHROPIC_BASE_URL、ANTHROPIC_AUTH_TOKEN（可选 ATOMS_MODELS）

# 推荐：启用 Docker 兄弟容器隔离（自动构建双运行时镜像 atoms-sandbox:local）
docker compose --profile sandbox up -d --build

# 轻量：不启动 docker-proxy，自动降级为受限子进程沙箱
# docker compose up -d --build

open http://localhost:8000
```

> - 网关跑在**宿主机**上时，`ANTHROPIC_BASE_URL` 请填 `http://host.docker.internal:<端口>/…`（容器内 `127.0.0.1` 指向容器自身）。
> - `--profile sandbox` 会启动 `docker-proxy`（最小权限 Docker Socket Proxy）并一次性运行 `sandbox-image`（仅用于构建 `atoms-sandbox:local` 镜像，构建完成后容器立即退出，可放心 `docker rm atoms-sandbox-image-1` 清理，不影响镜像本身）。

### 2. 本地开发（热更新）

```bash
# 后端（:8000）
python3.11 -m venv .venv && .venv/bin/pip install -e '.[dev]'
# --timeout-keep-alive 75：避免 Safari 复用默认 5s 超时已关闭的空闲连接
.venv/bin/uvicorn app.main:create_app --factory --port 8000 --timeout-keep-alive 75

# 前端（/api、/preview、/sandbox-preview 自动代理到后端）
npm run dev                  # 根目录启动：http://localhost:3000
cd frontend && npm run dev   # frontend 目录启动：http://localhost:5173
```

---

## 核心架构与一轮对话流程

```text
浏览器（Vue 3 SPA）
  │  POST /api/projects/{id}/chat            (发起对话，SSE 实时流)
  │  GET  /api/projects/{id}/run/stream      (断线/刷新重放缓冲并续接)
  │  GET  /api/projects/{id}/sandbox/logs/stream  (沙箱状态与实时日志 SSE)
  │  POST /api/projects/{id}/sandbox/keepalive    (页面可见或构建中 60s 心跳保活)
  ▼
FastAPI（lifespan 优雅停机 + IP 滑动窗口限流 + 预算熔断 + 单项目锁）
  │  后台 asyncio 任务（与 SSE 连接解耦）
  ▼
claude-agent-sdk query()
  ├─ Engineer：Alex（Read / Write / Edit / Glob / Grep + sandbox_exec）
  ├─ Team：Mike 主控（Agent 调度）→ Emma / Bob / Alex* / David / Sarah / Adrian / Iris
  ├─ Slides：16:9 幻灯片专属提示词（*仅 Alex 持有写文件与沙箱执行工具）
  └─ 安全边界：
       ├─ PreToolUse 路径牢笼（on_failure="block"）+ 宿主隔离 env（CLAUDE_CONFIG_DIR）
       └─ sandbox_exec 经 SandboxManager 路由至独立沙箱（依赖安装 / 语法检查 / 冒烟测试）
  │  StreamEvent / AssistantMessage / ResultMessage
  ▼
StreamAssembler ──▶ 语义事件 ──▶ AguiEncoder ──▶ AG-UI 帧
  │                                               │
  ├─ EventBus（内存缓冲 + 订阅广播）───────────────┘
  │                                               ▼
  └─ SQLite（FOREIGN KEY ON DELETE CASCADE）   前端同一套 dispatch()
       ├─ messages.events_json（合并连续增量）   实时流与历史回放共用
       ├─ versions（全量快照 + 保留上限 GC）
       └─ daily_usage（计费当量 token 预算）
  │
  ▼  构建结束 / 工作区变更（双轨预览路由）
  ├─ 【轨道 A · 纯静态前端】
  │    GET /preview/{id}/…（opaque origin 静态服务 + 错误探针/页面标题探针注入）
  │
  └─ 【轨道 B · 动态 / 全栈项目】
       前端自动触发 POST /api/projects/{id}/sandbox/start（或平滑 restart）
         ▼
       SandboxManager（单项目锁 + 空闲回收 Reaper）
         ├─ 优先：DockerSiblingDriver ──▶ Socket Proxy ──▶ 兄弟容器 atoms-sbx-{pid}
         │        （只读根文件系统 / CapDrop ALL / 非 root / 共享数据卷 / 资源限额）
         └─ 降级：SubprocessSandboxDriver（白名单 env / 独立进程组 / 127.0.0.1 随机端口）
         │  轮询端口就绪（wait_port_ready）+ 推送 stdout/stderr/lifecycle 日志至 SSE
         ▼
       ANY /sandbox-preview/{id}/…（安全反向代理 + CSP sandbox + 探针注入 + CORS 去重）
         ├─ 探测兼容：HEAD 返回 405/501 时自动回退 GET
         ├─ 普通工作台：PreviewPane 实时渲染 + 失败诊断卡（重试/看控制台）+ Auto-Fix
         └─ 幻灯片工作台：SlideFrame 桥接通信 + 懒加载缩略图 + 演讲模式 + pptxgenjs 导出
```

### 一轮对话的关键机制

1. **无状态 Session，状态即文件**：每轮开启新 session，上下文 = 文件树 + 最近对话 + 新消息，可随时切换 `Engineer` / `Team` / `Slides`。
2. **构建与沙箱协同**：智能体在写作过程中可调用 `sandbox_exec`（例如安装依赖、执行 `py_compile` / `node --check` 与一次性测试）；服务常驻启停统一交由 `SandboxManager` 在构建完成后自动完成，避免进程误杀或端口泄漏。
3. **断连不杀任务**：刷新或关闭页面后后台任务继续；重进页面通过 `GET /api/projects/{id}/run/stream` 续接缓冲与实时帧，断流后退避重连并在兜底时降级 3s 轮询。
4. **AG-UI 协议统一**：`RUN_STARTED` / `TEXT_MESSAGE_*` / `REASONING_*` / `TOOL_CALL_*` / `SUBAGENT_*` / `RUN_FINISHED`，私有语义（`files.changed`、`cage.denied`）走 `CUSTOM` 事件。
5. **沙箱按需唤醒与保活**：页面可见或构建进行中每 60s 发送 `keepalive` 续期，不展示干扰性的倒计时；空闲超时后自动休眠释放容器/进程，**工作区与数据库文件完整保留**。

---

## 双轨生成物契约

智能体无需用户显式提及“沙箱”或“前后端”，会根据业务需求自动选择最合适的交付轨道：

| 轨道 | 适用场景 | 目录与运行时 |
|---|---|---|
| **轨道 A · 纯静态前端** | 单机小游戏、官网落地页、纯客户端工具 | 根目录 `index.html` + `styles/` + `src/`（原生 ESM + `localStorage`），零冷启动秒开 |
| **轨道 B · 独立执行沙箱** | 需要数据库持久化、接口逻辑、鉴权、文件处理或现代构建链（Vite/React/Vue/TS）的应用 | 强制拆分为 `backend/` 与 `frontend/`：<br>• `backend/`：入口（`server.py` / `server.mjs`）、依赖清单（`requirements.txt` / `package.json`）、默认 SQLite（`backend/data/app.db`）<br>• `frontend/`：`index.html`、`styles/`、`src/` |

**全栈预览兼容约定**：
- 后端读取环境变量 `HOST`（默认 `127.0.0.1`）与 `PORT`（默认 `4173`），同端口托管 `../frontend` 静态资源与 `/api/*`（建议提供 `GET /api/health`）。
- 所有前端资源与接口请求使用**相对路径**（如 `./styles/main.css`、`./api/...`；Vite 打包须设 `base: './'`），兼容 `/sandbox-preview/{pid}/` 子路径。
- 后端建议处理 `OPTIONS` 预检并实现 `do_HEAD`（代理层亦已内建 `HEAD` 405/501 → `GET` 自动回退兜底）。
- 沙箱无 `allow-modals` / `allow-same-origin`，禁止依赖 `alert`/`confirm`/`prompt` 与根路径 `history.pushState`。

---

## 独立执行沙箱设计

- **双驱动自动探测（`ATOMS_SANDBOX_MODE=auto`）**：
  - **Docker 兄弟容器（`DockerSiblingDriver`）**：通过最小权限 `tecnativa/docker-socket-proxy` 调用 Docker Engine HTTP API（仅开放 `CONTAINERS`、`EXEC`、`POST`、`DELETE`、`NETWORKS`、`INFO`、`PING`），基于双运行时镜像 `atoms-sandbox:local`（Python 3.11 + Node.js 22 + SQLite3，非 root `UID 10001`）为每个项目拉起隔离容器。
  - **受限子进程降级（`SubprocessSandboxDriver`）**：无 Docker 引擎或 Socket Proxy 不可达时零改动自动降级，使用最小白名单 `env`、独立进程组与 `127.0.0.1` 随机端口。
- **容器与命令加固**：
  - 容器开启 `ReadonlyRootfs: true`、`CapDrop: ["ALL"]`、`no-new-privileges:true`、`/tmp` tmpfs、内存/CPU/PID 限额，且**不注入任何宿主机模型 Key 或敏感环境变量**。
  - 受限子进程模式拦截提权、宿主容器操作、`kill`/`pkill`/`os.kill` 与 `/proc` 遍历（防止智能体自杀或越界），并抹除输出中的宿主机绝对路径。
- **反代与前端体验**：
  - `/sandbox-preview/{pid}/*` 统一重写安全响应头（`CSP_SANDBOX`、`nosniff`、去重 `Access-Control-Allow-Origin: *`），对 HTML 注入错误与页面标题探针。
  - 仅在动态/沙箱项目展示**控制台**页签，提供日志筛选（`全部` / `输出` / `错误` / `系统`）、交互终端与快捷命令；预览连接异常时显示带「重试连接 / 查看控制台」的明确诊断卡。

---

## 安全、稳定性与成本

| 风险 | 防护措施 |
|---|---|
| 智能体越界读写文件 | `PreToolUse` 钩子解析并校验路径，越界即 `deny`（`on_failure="block"`） |
| 模型误调危险工具 | `permission_mode="dontAsk"` + 显式 `allowed_tools`；`Bash`/`WebFetch`/`WebSearch` 移出工具面，Team 模式仅 `Alex` 持写工具与 `sandbox_exec` |
| 沙箱逃逸与凭证外泄 | 最小权限 Socket Proxy、只读根文件系统、非 root 运行、环境变量白名单剥离宿主凭证、路径脱敏 |
| BYOK 网关探测 SSRF | 默认拒绝回环/私网/链路本地/`host.docker.internal`/`*.local`，DNS 单次解析直连；仅可通过 `ATOMS_ALLOW_PRIVATE_GATEWAY_PROBE=1` 显式放开 |
| 预览攻击宿主页面 | `iframe sandbox` 不含 `allow-same-origin`，附带 `CSP_SANDBOX` 与 `nosniff`；PPTX 导出渲染禁用 `allow-scripts` 并剥离脚本/事件属性 |
| 接口越界与并发冲突 | 文件/版本接口统一 `resolve_in_workspace`；单文件限制 `ATOMS_MAX_FILE_BYTES`（默认 512KB）；运行期写/删/回滚返回 `409` |
| 刷量、膨胀与优雅停机 | 按 IP 滑动窗口限流（默认 120 RPM）+ 全局并发闸（默认 2）+ `max_turns` + 日预算熔断；SQLite 外键级联删除 + 快照 GC；`lifespan` 优雅取消任务并清理沙箱 |

- **预算口径**：计费当量 token = `input×1 + output×5 + cache-read×0.1 + cache-creation×1.25`。
- **历史与流量优化**：流式事件落库前合并连续增量；详情接口通过 `history.compact_events` 裁剪大段源码/返回值并开启 gzip；聊天区首屏仅渲染最近轮次，上滑按需补全。

---

## 环境变量配置

### 模型网关与基础配置

| 变量 | 默认值 | 说明 |
|---|---|---|
| `ANTHROPIC_BASE_URL` / `ANTHROPIC_AUTH_TOKEN` | — | 服务端默认模型网关（必填；用户亦可在界面填写 BYOK） |
| `ATOMS_MODELS` | 空 | 模型下拉可选项（逗号分隔） |
| `ATOMS_DAILY_TOKEN_BUDGET` | `20000000` | 日预算（计费当量 token），次日自动恢复 |
| `ATOMS_MAX_TURNS` | `50` | 单轮最大 agentic 轮数 |
| `ATOMS_EFFORT` | `low` | 单步推理强度（`low` / `medium` / `high`），避免思考阶段过度起草代码 |
| `ATOMS_MAX_THINKING_TOKENS` | `1024` | 单步思考 token 上限（`0` 表示不限制），促使模型「思考→写文件」交替推进 |
| `ATOMS_SEMAPHORE` | `2` | 全局并发运行数 |
| `ATOMS_RATE_LIMIT_RPM` | `120` | 按客户端 IP 每分钟 `/api/*` 限流阈值（`<=0` 关闭） |
| `ATOMS_TRUST_PROXY_HEADERS` | `false` | 设为 `1` 信任反代传入的 `X-Forwarded-For` / `X-Real-IP`（Tailscale Funnel / FRP / Nginx 场景按需开启） |
| `ATOMS_MAX_FILE_BYTES` | `524288` | 单文件读写大小上限（字节，默认 512KB） |
| `ATOMS_MAX_SNAPSHOTS` | `30` | 单项目保留快照上限（超限自动 GC） |
| `ATOMS_ALLOW_PRIVATE_GATEWAY_PROBE` | `false` | 设为 `1` 允许 BYOK 探测私网/回环地址（仅限自托管调试） |
| `ATOMS_DATA_DIR` | `./data` | 数据目录：SQLite、工作区、快照、CLI 配置 |
| `ATOMS_STATIC_DIR` | 自动探测 | 前端构建产物目录（默认探测 `frontend/dist` 与 `/app/static`） |

### 独立执行沙箱配置

| 变量 | 默认值 | 说明 |
|---|---|---|
| `ATOMS_SANDBOX_MODE` | `auto` | `auto`（优先 Docker，不可用自动降级子进程）/ `docker` / `subprocess` |
| `ATOMS_SANDBOX_DOCKER_HOST` | 空 | Docker 引擎地址（如 `http://docker-proxy:2375` 或 `unix:///var/run/docker.sock`） |
| `ATOMS_SANDBOX_IMAGE` | `atoms-sandbox:local` | 兄弟容器使用的双运行时镜像（由 `Dockerfile.sandbox` 构建） |
| `ATOMS_SANDBOX_NETWORK` | 空 | 兄弟容器接入的共享桥接网络（Compose 默认 `atoms-sandbox-net`） |
| `ATOMS_SANDBOX_DATA_VOLUME` | 空 | 共享数据命名卷（Compose 默认 `atoms-data`，规避容器内路径映射陷阱） |
| `ATOMS_SANDBOX_VOLUME_SUBPATH` | `1` | 仅挂载当前项目工作区子路径 `workspaces/{pid}` 到 `/workspace`（旧版 Docker 自动回退） |
| `ATOMS_SANDBOX_HOST_DATA_DIR` | 空 | 使用宿主机 bind mount 时的宿主数据目录路径 |
| `ATOMS_SANDBOX_IDLE_TIMEOUT_SEC` | `600` | 沙箱空闲自动休眠秒数（保留全部工作区文件） |
| `ATOMS_SANDBOX_MAX_CONCURRENT` | `4` | 允许同时运行的最大沙箱数（超限按 LRU 自动休眠最久未活跃实例） |
| `ATOMS_SANDBOX_EXEC_TIMEOUT_SEC` | `30` | 单次终端/工具命令默认超时秒数 |
| `ATOMS_SANDBOX_MEMORY_MB` / `CPUS` / `PIDS_LIMIT` | `512` / `1.0` / `128` | Docker 兄弟容器内存、CPU 与进程数限额 |

---

## 项目结构

```text
Dockerfile                 主服务镜像（Python 3.11 + Node.js 22 + Claude Code CLI）
Dockerfile.sandbox         双运行时沙箱镜像（atoms-sandbox:local：Python 3.11 + Node.js 22 + SQLite3）
docker-compose.yml         编排主服务、可选 docker-proxy 与 sandbox-image 构建服务
.env.example               环境变量模板
.github/workflows/ci.yml   CI 门禁：pytest + vitest + vue-tsc + vite build + docker build
server.mjs                 本地开发 / Node 演示后端入口
sandbox-runtime.mjs        Node 侧独立沙箱运行时与安全反代（与 Python 侧策略对齐）
sandbox-runtime.test.mjs   Node 沙箱与反代回归测试

backend/
  app/
    main.py                FastAPI 装配、lifespan 优雅停机、限流与健康检查
    chat.py                chat SSE / run/stream 重连 / stop
    history.py             历史事件裁剪（compact_events）
    gateway.py             网关探测与 SSRF 防护
    projects.py            项目 CRUD、版本预览/回滚、ZIP 导出
    files.py               文件读写/重命名/删除与上限校验
    versions.py            快照、恢复、只读预览与 GC
    presets.py             预置作品导入与克隆
    preview.py             静态预览、CSP_SANDBOX 与错误/标题探针注入
    db.py                  SQLite 初始化与外键级联迁移
    sandbox/
      manager.py           沙箱生命周期、日志环形缓冲 + SSE 推送、空闲回收
      drivers.py           DockerSiblingDriver + SubprocessSandboxDriver
      policy.py            运行时探测、环境变量白名单、命令拦截与路径脱敏
      router.py            沙箱管理 API、keepalive 与 /sandbox-preview 反向代理
      agent_tool.py        面向智能体的受控 sandbox_exec 工具封装
    agent/
      runner.py stream.py agui.py cage.py options.py personas.py
      skills/*.md          8 位角色独立 Skill（含 _shared_contract 双轨契约与 slides）
  tests/                   后端 pytest / unittest 测试集（含 test_sandbox.py）

frontend/
  src/
    views/                 Home / Workbench / SlidesWorkbench
    components/            ChatPanel / PreviewPane / EditorPane / TerminalPane / VersionsPane / ApiConfigModal / Sidebar / ...
    composables/           useProjectRun / useSandbox / usePreviewReload
    previewState.ts        预览探测（含 HEAD→GET 回退）与页面标题解析
    sandboxState.ts        双轨路由判断、动态项目识别与控制台显隐策略
    slides/                pptxLayout / exportPptx / messages
```

---

## 测试与 CI

```bash
.venv/bin/pytest -q                          # 后端测试集
python3 -m unittest backend/tests/test_sandbox.py -v  # 沙箱策略/生命周期/反代回归
node --test sandbox-runtime.test.mjs         # Node 沙箱运行时测试
npm --prefix frontend test                   # 前端 Vitest 单元测试
npm --prefix frontend run lint               # vue-tsc 类型检查
npm --prefix frontend run build              # Vite 生产构建
```

仓库已配置 `.github/workflows/ci.yml`，在 Push / PR 时自动执行后端测试、前端测试、类型检查、前端构建与 Docker 镜像构建冒烟验证。

---

## 已知取舍与后续演进

- **定时任务页面（`ScheduledTasksView`）**：当前为浏览器 `localStorage` 本地草稿，尚未接入后端定时调度器，界面已明确标注。
- **鉴权与多租户**：为聚焦核心构建与沙箱链路，未引入登录注册与云端多租户；公网演示由限流 + 并发闸 + 日预算熔断兜底。
- **传递依赖审计**：`pptxgenjs@4.0.0` 间接依赖 `image-size`（涉及 JXL/HEIF/ICNS 解析告警）；本应用导出仅传入前端 `<canvas>` 生成的 PNG/JPEG data URL，不解析任意二进制图片，该路径不可达。
- **后续方向**：进程外模型网关 Token 代理注入、沙箱细粒度资源监控与按需预热池。
