"""SQLite 数据层（spec §6 三张表 + 日预算表）。

并发纪律：后台 runner 写库 + 前端 3s 轮询读库同时发生——
WAL + busy_timeout=5000 防 `database is locked`。
"""

from __future__ import annotations

import json
import sqlite3
import time
from datetime import datetime, timezone
from pathlib import Path
from uuid import uuid4

from .config import get_settings

DEFAULT_WORKSPACE_ID = "default"
DEFAULT_WORKSPACE_NAME = "Atoms 本地工作区"

SCHEMA = """
CREATE TABLE IF NOT EXISTS workspaces(
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS projects(
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL DEFAULT 'default',
  name TEXT NOT NULL,
  mode TEXT NOT NULL DEFAULT 'engineer',
  model TEXT,
  favorited INTEGER NOT NULL DEFAULT 0,
  auto_title INTEGER NOT NULL DEFAULT 0,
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
  created_at TEXT NOT NULL,
  FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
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
  UNIQUE(project_id, seq),
  FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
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
  PRIMARY KEY(preset_id, path),
  FOREIGN KEY (preset_id) REFERENCES presets(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS daily_usage(
  day TEXT PRIMARY KEY,
  tokens INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS preview_storage(
  project_id TEXT PRIMARY KEY,
  data_json TEXT NOT NULL DEFAULT '{}',
  updated_at INTEGER NOT NULL DEFAULT 0,
  FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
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


def _has_fk_cascade(conn: sqlite3.Connection, table: str) -> bool:
    rows = conn.execute(f"PRAGMA foreign_key_list({table})").fetchall()
    return any(str(r["on_delete"]).upper() == "CASCADE" for r in rows)


def _migrate_fk_cascade(conn: sqlite3.Connection) -> None:
    """将旧库缺少 ON DELETE CASCADE 的子表平滑重建为带外键级联的新表。"""
    if not _has_fk_cascade(conn, "messages"):
        conn.execute("PRAGMA foreign_keys=OFF")
        try:
            conn.executescript(
                """
                BEGIN IMMEDIATE;
                DELETE FROM messages WHERE project_id NOT IN (SELECT id FROM projects);
                CREATE TABLE messages_new(
                  id INTEGER PRIMARY KEY AUTOINCREMENT,
                  project_id TEXT NOT NULL,
                  role TEXT NOT NULL,
                  content TEXT NOT NULL DEFAULT '',
                  events_json TEXT NOT NULL DEFAULT '[]',
                  cost_usd REAL,
                  duration_ms INTEGER,
                  usage_json TEXT,
                  model TEXT,
                  created_at TEXT NOT NULL,
                  FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
                );
                INSERT INTO messages_new SELECT id, project_id, role, content, events_json,
                  cost_usd, duration_ms, usage_json, model, created_at FROM messages;
                DROP TABLE messages;
                ALTER TABLE messages_new RENAME TO messages;
                CREATE INDEX IF NOT EXISTS idx_messages_project ON messages(project_id, id);
                COMMIT;
                """
            )
        finally:
            conn.execute("PRAGMA foreign_keys=ON")

    if not _has_fk_cascade(conn, "versions"):
        conn.execute("PRAGMA foreign_keys=OFF")
        try:
            conn.executescript(
                """
                BEGIN IMMEDIATE;
                DELETE FROM versions WHERE project_id NOT IN (SELECT id FROM projects);
                CREATE TABLE versions_new(
                  id INTEGER PRIMARY KEY AUTOINCREMENT,
                  project_id TEXT NOT NULL,
                  seq INTEGER NOT NULL,
                  summary TEXT,
                  source TEXT NOT NULL,
                  manifest_json TEXT,
                  created_at TEXT NOT NULL,
                  UNIQUE(project_id, seq),
                  FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
                );
                INSERT INTO versions_new SELECT id, project_id, seq, summary, source,
                  manifest_json, created_at FROM versions;
                DROP TABLE versions;
                ALTER TABLE versions_new RENAME TO versions;
                CREATE INDEX IF NOT EXISTS idx_versions_project ON versions(project_id, seq);
                COMMIT;
                """
            )
        finally:
            conn.execute("PRAGMA foreign_keys=ON")


def init() -> None:
    get_settings().ensure_dirs()
    conn = get_conn()
    try:
        conn.executescript(SCHEMA)
        cols = {row["name"] for row in conn.execute("PRAGMA table_info(projects)").fetchall()}
        if "favorited" not in cols:
            conn.execute("ALTER TABLE projects ADD COLUMN favorited INTEGER NOT NULL DEFAULT 0")
        if "auto_title" not in cols:
            conn.execute("ALTER TABLE projects ADD COLUMN auto_title INTEGER NOT NULL DEFAULT 0")
        if "workspace_id" not in cols:
            conn.execute(
                "ALTER TABLE projects ADD COLUMN workspace_id TEXT NOT NULL DEFAULT 'default'"
            )
        now = now_iso()
        conn.execute(
            "INSERT OR IGNORE INTO workspaces(id, name, created_at, updated_at) VALUES (?, ?, ?, ?)",
            (DEFAULT_WORKSPACE_ID, DEFAULT_WORKSPACE_NAME, now, now),
        )
        conn.execute(
            "UPDATE projects SET workspace_id = ? WHERE workspace_id IS NULL OR workspace_id = ''",
            (DEFAULT_WORKSPACE_ID,),
        )
        _migrate_fk_cascade(conn)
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


def reconcile_dangling_turns() -> int:
    """启动自愈：为因服务重启意外中断、末尾悬空 user 消息的项目补齐一条 assistant 中断说明。

    幂等：只有最后一条消息仍为 role='user' 的项目会被收尾，重复调用返回 0。
    """
    conn = get_conn()
    recovered = 0
    try:
        rows = conn.execute(
            """
            SELECT m.project_id
            FROM messages m
            INNER JOIN (
                SELECT project_id, MAX(id) AS max_id
                FROM messages
                GROUP BY project_id
            ) latest ON m.id = latest.max_id
            WHERE m.role = 'user'
            """
        ).fetchall()
        if not rows:
            return 0
        now = now_iso()
        ts_ms = int(time.time() * 1000)
        msg_text = "服务重启导致上一轮构建意外中断，工作区中已写入的文件已保留，可继续发送消息恢复或重试。"
        events_json = json.dumps(
            [
                {
                    "type": "RUN_ERROR",
                    "message": msg_text,
                    "code": "server_restarted",
                    "timestamp": ts_ms,
                }
            ],
            ensure_ascii=False,
        )
        for row in rows:
            pid = str(row["project_id"])
            conn.execute(
                "INSERT INTO messages(project_id, role, content, events_json, created_at)"
                " VALUES (?, 'assistant', ?, ?, ?)",
                (pid, msg_text, events_json, now),
            )
            conn.execute("UPDATE projects SET updated_at = ? WHERE id = ?", (now, pid))
            recovered += 1
        conn.commit()
    finally:
        conn.close()
    return recovered
