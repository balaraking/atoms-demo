"""SQLite 数据层（spec §6 三张表 + 日预算表）。

并发纪律：后台 runner 写库 + 前端 3s 轮询读库同时发生——
WAL + busy_timeout=5000 防 `database is locked`。
"""

from __future__ import annotations

import sqlite3
from datetime import datetime, timezone
from pathlib import Path
from uuid import uuid4

from .config import get_settings

SCHEMA = """
CREATE TABLE IF NOT EXISTS projects(
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  mode TEXT NOT NULL DEFAULT 'engineer',
  model TEXT,
  favorited INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS messages(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id TEXT NOT NULL,
  role TEXT NOT NULL,
  content TEXT NOT NULL DEFAULT '',
  events_json TEXT NOT NULL DEFAULT '[]',
  cost_usd REAL,
  duration_ms INTEGER,
  usage_json TEXT,
  model TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_messages_project ON messages(project_id, id);
CREATE TABLE IF NOT EXISTS versions(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  summary TEXT,
  source TEXT NOT NULL,
  manifest_json TEXT,
  created_at TEXT NOT NULL,
  UNIQUE(project_id, seq)
);
CREATE INDEX IF NOT EXISTS idx_versions_project ON versions(project_id, seq);
CREATE TABLE IF NOT EXISTS presets(
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  mode TEXT NOT NULL DEFAULT 'engineer',
  content_hash TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS preset_files(
  preset_id TEXT NOT NULL,
  path TEXT NOT NULL,
  content TEXT NOT NULL,
  PRIMARY KEY(preset_id, path)
);
CREATE TABLE IF NOT EXISTS daily_usage(
  day TEXT PRIMARY KEY,
  tokens INTEGER NOT NULL DEFAULT 0
);
"""

# 计费权重（相对 input token 单价）：真实 agent 一轮里 ~94% 是 cache-read
# （单价约 1/10），按原样求和会把一次构建算成数百万 tokens 并烧穿日预算。
# 产出 token 单价约为输入的 5 倍。
_TOKEN_WEIGHTS = (
    ("input_tokens", 1.0),
    ("output_tokens", 5.0),
    ("cache_read_input_tokens", 0.1),
    ("cache_creation_input_tokens", 1.25),
    ("inputTokens", 1.0),
    ("outputTokens", 5.0),
    ("cacheReadInputTokens", 0.1),
    ("cacheCreationInputTokens", 1.25),
)


def db_path() -> Path:
    return get_settings().data_dir / "atoms.db"


def get_conn() -> sqlite3.Connection:
    conn = sqlite3.connect(db_path(), timeout=5.0)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA foreign_keys=ON")
    conn.execute("PRAGMA busy_timeout=5000")
    return conn


def init() -> None:
    get_settings().ensure_dirs()
    conn = get_conn()
    try:
        conn.executescript(SCHEMA)
        cols = {row["name"] for row in conn.execute("PRAGMA table_info(projects)").fetchall()}
        if "favorited" not in cols:
            conn.execute("ALTER TABLE projects ADD COLUMN favorited INTEGER NOT NULL DEFAULT 0")
        conn.commit()
    finally:
        conn.close()


def new_project_id() -> str:
    return uuid4().hex[:12]


def tokens_of(usage: dict | None) -> int:
    """按计费当量折算 token 数（input×1 + output×5 + cache_read×0.1 + cache_creation×1.25）。

    网关模型 USD 估算不可信时，这是日预算的真实计量口径。
    """
    if not isinstance(usage, dict):
        return 0
    total = 0.0
    for key, weight in _TOKEN_WEIGHTS:
        value = usage.get(key)
        if isinstance(value, (int, float)):
            total += value * weight
    return int(round(total))


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def today() -> str:
    """UTC 日（日预算的 key）。"""
    return datetime.now(timezone.utc).date().isoformat()


def daily_tokens(day: str) -> int:
    conn = get_conn()
    try:
        row = conn.execute("SELECT tokens FROM daily_usage WHERE day=?", (day,)).fetchone()
        return int(row["tokens"]) if row else 0
    finally:
        conn.close()


def add_daily_tokens(day: str, tokens: int) -> None:
    """原子累计（ON CONFLICT upsert）。"""
    conn = get_conn()
    try:
        conn.execute(
            "INSERT INTO daily_usage(day, tokens) VALUES (?, ?)"
            " ON CONFLICT(day) DO UPDATE SET tokens = tokens + excluded.tokens",
            (day, tokens),
        )
        conn.commit()
    finally:
        conn.close()
