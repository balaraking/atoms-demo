"""版本快照与回滚（spec §12）。

- 快照 = workspace 全量拷贝到 data/snapshots/{pid}/v{seq}/ + manifest 行
- 回滚即新版本：restore(v1) → 拷回文件 + 生成 v(n+1) 行 source='restore'
- 当前生效版本 = 最大 seq（Versions 面板标记 current）
"""

from __future__ import annotations

import json
import shutil
import sqlite3
from pathlib import Path

from . import db
from .agent.cage import resolve_in_workspace
from .config import get_settings

MAX_SNAPSHOT_FILES = 500


def _snapshot_dir(pid: str, seq: int) -> Path:
    return get_settings().snapshots_of(pid) / f"v{seq}"


def _next_seq(conn: sqlite3.Connection, pid: str) -> int:
    row = conn.execute(
        "SELECT COALESCE(MAX(seq), 0) AS m FROM versions WHERE project_id = ?", (pid,)
    ).fetchone()
    return int(row["m"]) + 1


def _touch_project(conn: sqlite3.Connection, pid: str) -> None:
    conn.execute("UPDATE projects SET updated_at = ? WHERE id = ?", (db.now_iso(), pid))


def _prune_old_snapshots(conn: sqlite3.Connection, pid: str, keep: int) -> None:
    if keep <= 0:
        return
    rows = conn.execute(
        "SELECT seq FROM versions WHERE project_id = ? ORDER BY seq DESC",
        (pid,),
    ).fetchall()
    for stale in rows[keep:]:
        seq = int(stale["seq"])
        conn.execute("DELETE FROM versions WHERE project_id = ? AND seq = ?", (pid, seq))
        shutil.rmtree(_snapshot_dir(pid, seq), ignore_errors=True)


def snapshot(project_id: str, source: str, summary: str) -> int:
    """把当前 workspace 全量拷贝为下一个版本快照，返回 seq。"""
    from .files import list_workspace_files  # 延迟导入避免 files↔versions 循环

    settings = get_settings()
    ws = settings.workspace_of(project_id)
    files = list_workspace_files(ws)

    conn = db.get_conn()
    try:
        # BEGIN IMMEDIATE：先拿写锁再读 MAX(seq)——并发快照（轮末 + 手改）不撞号（评审 I2）
        conn.isolation_level = None
        conn.execute("BEGIN IMMEDIATE")
        seq = _next_seq(conn, project_id)
        dest = _snapshot_dir(project_id, seq)
        dest.mkdir(parents=True, exist_ok=True)
        copied: list[str] = []
        for rel in files[:MAX_SNAPSHOT_FILES]:
            src_file = resolve_in_workspace(ws, rel)
            dst_file = resolve_in_workspace(dest, rel)
            if src_file is None or dst_file is None or not src_file.is_file():
                continue
            dst_file.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(src_file, dst_file)
            copied.append(rel)
        conn.execute(
            "INSERT INTO versions(project_id, seq, summary, source, manifest_json, created_at)"
            " VALUES (?, ?, ?, ?, ?, ?)",
            (
                project_id,
                seq,
                summary,
                source,
                json.dumps({"files": copied}, ensure_ascii=False),
                db.now_iso(),
            ),
        )
        _prune_old_snapshots(conn, project_id, settings.max_snapshots_per_project)
        _touch_project(conn, project_id)
        conn.execute("COMMIT")
        return seq
    except Exception:
        try:
            conn.execute("ROLLBACK")
        except Exception:  # noqa: BLE001
            pass
        raise
    finally:
        conn.close()


def restore(project_id: str, seq: int) -> dict:
    """快照拷回工作区（完整恢复：移除快照之后新增的文件）并生成 restore 新版本。"""
    from .files import list_workspace_files  # 延迟导入避免 files↔versions 循环

    settings = get_settings()
    ws = settings.workspace_of(project_id)
    src = _snapshot_dir(project_id, seq)
    if not src.is_dir():
        raise FileNotFoundError(f"版本 v{seq} 不存在")

    conn = db.get_conn()
    try:
        conn.isolation_level = None
        conn.execute("BEGIN IMMEDIATE")
        row = conn.execute(
            "SELECT manifest_json FROM versions WHERE project_id = ? AND seq = ?",
            (project_id, seq),
        ).fetchone()
        manifest: dict = json.loads(row["manifest_json"]) if row and row["manifest_json"] else {}
        raw_files: list[str] = manifest.get("files") or [
            p.relative_to(src).as_posix() for p in src.rglob("*") if p.is_file()
        ]
        safe_pairs: list[tuple[str, Path, Path]] = []
        for rel in raw_files:
            src_file = resolve_in_workspace(src, rel)
            dst_file = resolve_in_workspace(ws, rel)
            if src_file is None or dst_file is None or not src_file.is_file():
                raise ValueError(f"快照文件路径非法或缺失：{rel}")
            safe_pairs.append((rel, src_file, dst_file))

        # 完整恢复：先清空工作区现存文件（不含目录），再拷回快照
        for existing in list_workspace_files(ws):
            target = resolve_in_workspace(ws, existing)
            if target is not None and target.is_file():
                target.unlink()
        for d in sorted((p for p in ws.rglob("*") if p.is_dir()), key=lambda p: len(p.parts), reverse=True):
            try:
                d.rmdir()
            except OSError:
                pass
        copied: list[str] = []
        for rel, src_file, dst_file in safe_pairs:
            dst_file.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(src_file, dst_file)
            copied.append(rel)

        new_seq = _next_seq(conn, project_id)
        conn.execute(
            "INSERT INTO versions(project_id, seq, summary, source, manifest_json, created_at)"
            " VALUES (?, ?, ?, ?, ?, ?)",
            (
                project_id,
                new_seq,
                f"回滚至 v{seq}",
                "restore",
                json.dumps({"files": copied}, ensure_ascii=False),
                db.now_iso(),
            ),
        )
        _prune_old_snapshots(conn, project_id, settings.max_snapshots_per_project)
        _touch_project(conn, project_id)
        conn.execute("COMMIT")
        return {"seq": new_seq, "source": "restore", "summary": f"回滚至 v{seq}"}
    except Exception:
        try:
            conn.execute("ROLLBACK")
        except Exception:  # noqa: BLE001
            pass
        raise
    finally:
        conn.close()


def get_version_file(project_id: str, seq: int, path: str = "") -> dict:
    """只读读取指定版本快照的文件清单或单个文件内容（供版本预览/对比使用）。"""
    src = _snapshot_dir(project_id, seq)
    if not src.is_dir():
        raise FileNotFoundError(f"版本 v{seq} 不存在")
    conn = db.get_conn()
    try:
        row = conn.execute(
            "SELECT seq, summary, source, manifest_json, created_at"
            " FROM versions WHERE project_id = ? AND seq = ?",
            (project_id, seq),
        ).fetchone()
    finally:
        conn.close()
    if row is None:
        raise FileNotFoundError(f"版本 v{seq} 不存在")
    files = json.loads(row["manifest_json"] or "{}").get("files") or []
    if not path:
        return {
            "seq": row["seq"],
            "summary": row["summary"],
            "source": row["source"],
            "created_at": row["created_at"],
            "files": files,
        }
    target = resolve_in_workspace(src, path)
    if target is None or not target.is_file():
        raise FileNotFoundError("快照中不存在该文件")
    try:
        content = target.read_text(encoding="utf-8")
    except UnicodeDecodeError:
        content = target.read_bytes().decode("utf-8", errors="replace")
    return {"seq": seq, "path": path, "content": content}


def list_versions(project_id: str) -> list[dict]:
    """版本列表（含当前生效标记 = 最大 seq）。"""
    conn = db.get_conn()
    try:
        rows = conn.execute(
            "SELECT seq, summary, source, manifest_json, created_at"
            " FROM versions WHERE project_id = ? ORDER BY seq",
            (project_id,),
        ).fetchall()
    finally:
        conn.close()
    max_seq = rows[-1]["seq"] if rows else None
    out: list[dict] = []
    for row in rows:
        out.append(
            {
                "seq": row["seq"],
                "summary": row["summary"],
                "source": row["source"],
                "files": (json.loads(row["manifest_json"] or "{}").get("files") or []),
                "created_at": row["created_at"],
                "current": row["seq"] == max_seq,
            }
        )
    return out
