# Atoms Demo 单容器镜像。
#
#   docker build -t atoms-demo .
#   docker run -d -p 8000:8000 -v atoms-data:/data --env-file backend/.env atoms-demo
#
# 三阶段：前端构建（Node）→ Python 依赖（venv）→ 运行时（Python 3.11 + Node 22）。
# 运行时同时内置 Python 与 Node，确保未启用兄弟容器（降级受限子进程沙箱）时也能执行
# node/npm/python3/sqlite3 命令。

ARG NODE_IMAGE=node:22-alpine
ARG NODE_RUNTIME_IMAGE=node:22-bookworm-slim
ARG PYTHON_IMAGE=python:3.11-slim

# PyPI 较慢的地区可在构建时覆盖：--build-arg PIP_INDEX_URL=<镜像地址>
ARG PIP_INDEX_URL=https://pypi.org/simple

# ---- 阶段 1：前端 ----
FROM ${NODE_IMAGE} AS frontend
WORKDIR /build
COPY frontend/package.json frontend/package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci --no-audit --no-fund
COPY frontend/ ./
RUN npm run build

# ---- 阶段 1.5：Debian glibc Node 运行时（匹配 python:3.11-slim） ----
FROM ${NODE_RUNTIME_IMAGE} AS nodebin

# ---- 阶段 2：Python 依赖（独立 venv，便于整体拷贝） ----
FROM ${PYTHON_IMAGE} AS builder
ARG PIP_INDEX_URL
# PIP_DISABLE_PIP_VERSION_CHECK=1
WORKDIR /build
COPY pyproject.toml README.md ./
COPY backend/ backend/
# BuildKit 缓存挂载：重复构建不必重新下载 SDK 的大 wheel
RUN --mount=type=cache,target=/root/.cache/pip \
    python -m venv /opt/venv \
    && /opt/venv/bin/pip install --quiet --upgrade pip \
    && /opt/venv/bin/pip install --quiet --index-url "${PIP_INDEX_URL}" .

# ---- 阶段 3：运行时 ----
FROM ${PYTHON_IMAGE} AS runtime
COPY --from=builder /opt/venv /opt/venv
ENV PATH="/opt/venv/bin:$PATH" \
    PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    HOME=/tmp

# SDK 自带的 CLI 二进制走 HTTPS 访问模型网关；libstdc++6 供 Node 22 运行时依赖
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates libstdc++6 \
    && rm -rf /var/lib/apt/lists/*

# 装入 Node.js 22 + npm/npx，使降级子进程沙箱同样支持 Node/Express/Vite 全栈项目
COPY --from=nodebin /usr/local/bin/node /usr/local/bin/node
COPY --from=nodebin /usr/local/lib/node_modules /usr/local/lib/node_modules
RUN ln -sf ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm \
    && ln -sf ../lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx \
    && ln -sf ../lib/node_modules/corepack/dist/corepack.js /usr/local/bin/corepack \
    && node -v \
    && npm -v \
    && python3 -c "import sqlite3; print('sqlite3', sqlite3.sqlite_version)"

# 构建期校验：包内非 .py 资源（如 agent/skills/*.md）确实随 wheel 装进了 site-packages。
# 本地跑源码不会暴露漏打包的问题，缺失时若不校验会拖到容器启动 create_app() 才报错。
RUN cd / \
    && python -c "from app.agent import personas; [personas.load_skill_prompt(s['skill']) for s in personas.AGENTS_CATALOG]" \
    || { echo "persona skills missing from the installed package; check [tool.setuptools.package-data] in pyproject.toml"; exit 1; }

WORKDIR /app
COPY --from=frontend /build/dist /app/static
COPY backend/seed/ /app/seed/

# 构建期校验：SDK 自带的 CLI 能在本镜像里执行（架构/glibc 不匹配会在这里失败）。
# SDK 0.2.205 自带 Claude Code 2.1.358；升级 SDK 后这里会打印新的版本号。
RUN CLI="$(python -c "import pathlib, claude_agent_sdk as s; print(pathlib.Path(s.__file__).parent / '_bundled' / 'claude')")" \
    && test -x "$CLI" \
    && "$CLI" --version

# 非 root 运行；数据目录交给 volumes（具名卷首次挂载会继承这里的属主）
RUN useradd --create-home --uid 10001 atoms \
    && mkdir -p /data \
    && chown -R atoms:atoms /data /app/static /app/seed
USER atoms

ENV ATOMS_DATA_DIR=/data \
    ATOMS_STATIC_DIR=/app/static \
    ATOMS_SEED_DIR=/app/seed
VOLUME ["/data"]
EXPOSE 8000

# /api/health 会顺带探测模型网关（最多 3s，带 30s 缓存），所以超时给足余量；
# 网关不可达不影响容器存活判定——ok 仍为 true，问题显示在首页横幅上。
HEALTHCHECK --interval=30s --timeout=8s --start-period=20s --retries=3 \
    CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/api/health', timeout=5)" || exit 1

# --timeout-keep-alive：uvicorn 默认 5s 就关闭空闲 keep-alive 连接，正好落在
# 用户看完回答、准备追问的时间点；Safari 18+ 复用已被服务端 FIN 的连接时会直接报
# "网络连接已中断"（WebKit bug 318554 / 215631）。调到 75s（高于 Safari 约 60s 的
# 连接池空闲窗口），让浏览器先放弃空闲连接，避免复用已关闭连接。
CMD ["uvicorn", "app.main:create_app", "--factory", "--host", "0.0.0.0", "--port", "8000", "--proxy-headers", "--forwarded-allow-ips=*", "--timeout-keep-alive", "75"]
