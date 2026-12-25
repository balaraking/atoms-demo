"""预置作品：仓库内源码目录 → 数据库，以及克隆为带文件的独立项目。

- 事实来源是 `backend/seed/presets/<id>/`（preset.json + files/），随镜像发布。
- 每次启动把目录同步进 presets / preset_files 两张表（内容哈希未变则跳过）；
  数据库在数据卷里，换机器或重建卷后靠这一步把预置带回来。
- 克隆只读数据库：新建项目 → 写入工作区 → 生成 v1 版本。不发消息、不调 agent，
  所以克隆出的项目是独立副本，之后的修改不影响预置。
"""

from __future__ import annotations

import hashlib
import json
from pathlib import Path

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from . import db, seed, versions
from .agent.cage import resolve_in_workspace
from .config import get_settings
from .db import get_conn
from .projects import _project_dict

router = APIRouter(prefix="/api/presets", tags=["presets"])

PRESETS_DIRNAME = "presets"
MAX_PRESET_FILES = 200


class PresetClone(BaseModel):
    name: str | None = None
    model: str | None = None
    workspace_id: str | None = None


def _default_seed_dir() -> Path:
    return seed.DEFAULT_SEED_DIR / PRESETS_DIRNAME


def _read_files(files_root: Path) -> dict[str, str]:
    """读取预置源码：只收工作区内、非点开头、UTF-8 可解码的普通文件。"""
    if not files_root.is_dir():
        return {}
    files: dict[str, str] = {}
    for path in sorted(files_root.rglob("*")):
        if path.is_symlink() or not path.is_file():
            continue
        rel = path.relative_to(files_root).as_posix()
        if any(part.startswith(".") for part in Path(rel).parts):
            continue
        if resolve_in_workspace(files_root, rel) is None:
            continue  # 越界路径：不进库
        try:
            files[rel] = path.read_text(encoding="utf-8")
        except (UnicodeDecodeError, OSError):
            continue  # 二进制或读不出：预置只支持纯文本
    if len(files) > MAX_PRESET_FILES:
        raise ValueError("预置文件过多")
    return files


def load_one(preset_dir: Path) -> dict | None:
    """读取一个预置目录；清单损坏或不完整时返回 None（不阻塞启动）。"""
    manifest_path = preset_dir / "preset.json"
    if not preset_dir.is_dir() or not manifest_path.is_file():
        return None
    try:
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        preset_id = str(manifest.get("id") or preset_dir.name)
        title = str(manifest.get("title") or "").strip()
        if not title:
            return None
        return {
            "id": preset_id,
            "title": title,
            "description": str(manifest.get("description") or "").strip(),
            "mode": str(manifest.get("mode") or "engineer"),
            "files": _read_files(preset_dir / "files"),
        }
    except (OSError, ValueError, AttributeError):
        return None


def load_all(seed_dir: Path | None = None) -> list[dict]:
    root = seed_dir or _default_seed_dir()
    if not root.is_dir():
        return []
    out = []
    for entry in sorted(root.iterdir()):
        preset = load_one(entry)
        if preset is not None:
            out.append(preset)
    return out


def _content_hash(files: dict[str, str]) -> str:
    digest = hashlib.sha256()
    for rel in sorted(files):
        digest.update(rel.encode("utf-8"))
        digest.update(b"\0")
        digest.update(files[rel].encode("utf-8"))
        digest.update(b"\0")
    return digest.hexdigest()


def sync(seed_dir: Path | None = None) -> list[str]:
    """把预置目录同步进数据库，返回库中现有的预置 id（升序）。"""
    presets = load_all(seed_dir)
    conn = get_conn()
    try:
        conn.isolation_level = None
        conn.execute("BEGIN IMMEDIATE")
        seen: set[str] = set()
        for preset in presets:
            pid = preset["id"]
            seen.add(pid)
            chash = _content_hash(preset["files"])
            row = conn.execute(
                "SELECT content_hash FROM presets WHERE id = ?", (pid,)
            ).fetchone()
            if row is not None and row["content_hash"] == chash:
                continue
            now = db.now_iso()
            conn.execute(
                "INSERT INTO presets(id, title, description, mode, content_hash, created_at, updated_at)"
                " VALUES (?, ?, ?, ?, ?, ?, ?)"
                " ON CONFLICT(id) DO UPDATE SET title=excluded.title, description=excluded.description,"
                " mode=excluded.mode, content_hash=excluded.content_hash, updated_at=excluded.updated_at",
                (pid, preset["title"], preset["description"], preset["mode"], chash, now, now),
            )
            conn.execute("DELETE FROM preset_files WHERE preset_id = ?", (pid,))
            for rel, content in preset["files"].items():
                conn.execute(
                    "INSERT INTO preset_files(preset_id, path, content) VALUES (?, ?, ?)",
                    (pid, rel, content),
                )
        # 目录已不存在的预置：从库里移除（已克隆的项目是独立副本，不受影响）
        for stale in conn.execute("SELECT id FROM presets").fetchall():
            if stale["id"] not in seen:
                conn.execute("DELETE FROM preset_files WHERE preset_id = ?", (stale["id"],))
                conn.execute("DELETE FROM presets WHERE id = ?", (stale["id"],))
        conn.execute("COMMIT")
    except Exception:
        try:
            conn.execute("ROLLBACK")
        except Exception:  # noqa: BLE001
            pass
        raise
    finally:
        conn.close()
    return sorted(p["id"] for p in presets)


def list_presets() -> list[dict]:
    conn = get_conn()
    try:
        rows = conn.execute(
            "SELECT p.id, p.title, p.description, p.mode, COUNT(f.path) AS file_count"
            " FROM presets p LEFT JOIN preset_files f ON f.preset_id = p.id"
            " GROUP BY p.id ORDER BY p.id"
        ).fetchall()
    finally:
        conn.close()
    return [dict(r) for r in rows]


def clone(
    preset_id: str,
    name: str | None = None,
    model: str | None = None,
    workspace_id: str | None = None,
) -> dict:
    """把预置克隆为一个新项目：写入工作区 + v1 版本。返回值同项目详情里的 project。"""
    conn = get_conn()
    try:
        preset = conn.execute(
            "SELECT title, mode FROM presets WHERE id = ?", (preset_id,)
        ).fetchone()
        files = conn.execute(
            "SELECT path, content FROM preset_files WHERE preset_id = ?", (preset_id,)
        ).fetchall()
    finally:
        conn.close()
    if preset is None:
        raise LookupError(f"预置 {preset_id} 不存在")
    if not files:
        raise ValueError(f"预置 {preset_id} 没有文件")

    pid = db.new_project_id()
    now = db.now_iso()
    project_name = (name or "").strip() or preset["title"]
    mode = preset["mode"]

    ws = get_settings().workspace_of(pid)
    try:
        ws.mkdir(parents=True, exist_ok=True)
        for f in files:
            target = resolve_in_workspace(ws, f["path"])
            if target is None:
                raise ValueError(f"预置文件路径越界：{f['path']}")
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text(f["content"], encoding="utf-8")

        target_ws = (workspace_id or "").strip() or db.DEFAULT_WORKSPACE_ID
        conn = get_conn()
        try:
            ws_row = conn.execute("SELECT id FROM workspaces WHERE id = ?", (target_ws,)).fetchone()
            if ws_row is None:
                target_ws = db.DEFAULT_WORKSPACE_ID
            conn.execute(
                "INSERT INTO projects(id, workspace_id, name, mode, model, created_at, updated_at)"
                " VALUES (?, ?, ?, ?, ?, ?, ?)",
                (pid, target_ws, project_name, mode, model, now, now),
            )
            conn.commit()
        finally:
            conn.close()
        versions.snapshot(pid, "preset", f"来自预置：{preset['title']}")
    except Exception:
        import shutil

        shutil.rmtree(ws, ignore_errors=True)
        raise

    conn = get_conn()
    try:
        row = conn.execute("SELECT * FROM projects WHERE id = ?", (pid,)).fetchone()
    finally:
        conn.close()
    return _project_dict(row)


@router.get("")
def presets_list() -> list[dict]:
    return list_presets()


@router.post("/{preset_id}/clone")
def presets_clone(preset_id: str, body: PresetClone) -> dict:
    try:
        return clone(preset_id, body.name, body.model, body.workspace_id)
    except LookupError as exc:
        raise HTTPException(404, str(exc))
    except ValueError as exc:
        raise HTTPException(409, str(exc))
