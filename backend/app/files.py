"""工作区文件读写（REST 面同样走牢笼）与文件树枚举。"""

from __future__ import annotations

from pathlib import Path

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from . import db, runs, versions
from .agent.cage import resolve_in_workspace
from .config import get_settings
from .db import get_conn
from .schemas import FileRename, FileWrite

router = APIRouter(prefix="/api/projects", tags=["files"])


def _require_workspace(pid: str) -> Path:
    ws = get_settings().workspace_of(pid)
    if not ws.is_dir():
        conn = get_conn()
        try:
            row = conn.execute("SELECT id FROM projects WHERE id = ?", (pid,)).fetchone()
        finally:
            conn.close()
        if row is None:
            raise HTTPException(404, "项目不存在")
        ws.mkdir(parents=True, exist_ok=True)
    return ws


def _touch(pid: str) -> None:
    conn = get_conn()
    try:
        conn.execute("UPDATE projects SET updated_at = ? WHERE id = ?", (db.now_iso(), pid))
        conn.commit()
    finally:
        conn.close()


def _is_dot_path(rel: str) -> bool:
    return any(part.startswith(".") for part in Path(rel).parts if part not in ("", "."))


def list_workspace_files(ws: Path) -> list[str]:
    """工作区文件相对路径清单（跳过点开头路径与符号链接）。"""
    out: list[str] = []
    for path in sorted(ws.rglob("*")):
        if path.is_symlink():
            continue
        if not path.is_file():
            continue
        rel = path.relative_to(ws)
        if any(part.startswith(".") for part in rel.parts):
            continue
        out.append(rel.as_posix())
    return out


@router.get("/{pid}/files")
def read_file(pid: str, path: str = ""):
    ws = _require_workspace(pid)
    if not path:
        return {"files": list_workspace_files(ws)}
    resolved = resolve_in_workspace(ws, path)
    if resolved is None or not resolved.is_file():
        raise HTTPException(404, "文件不存在")
    max_bytes = get_settings().max_file_bytes
    if resolved.stat().st_size > max_bytes:
        raise HTTPException(413, f"文件超过大小上限（{max_bytes // 1024} KB）")
    try:
        content = resolved.read_text(encoding="utf-8")
    except UnicodeDecodeError:
        content = resolved.read_bytes().decode("utf-8", errors="replace")
    return {"path": path, "content": content}


@router.put("/{pid}/files")
def write_file(pid: str, body: FileWrite):
    if pid in runs.RUNS:
        raise HTTPException(409, "该项目有进行中的任务，完成或停止后再编辑")
    max_bytes = get_settings().max_file_bytes
    if len(body.content.encode("utf-8")) > max_bytes:
        raise HTTPException(413, f"文件超过大小上限（{max_bytes // 1024} KB）")
    ws = _require_workspace(pid)
    resolved = resolve_in_workspace(ws, body.path)
    if resolved is None:
        raise HTTPException(400, "路径越界 workspace")
    rel = resolved.relative_to(ws.resolve()).as_posix()
    resolved.parent.mkdir(parents=True, exist_ok=True)
    resolved.write_text(body.content, encoding="utf-8")
    _touch(pid)

    seq = versions.snapshot(pid, "edit", f"手动编辑 {rel}")
    return {"ok": True, "path": rel, "seq": seq}


@router.post("/{pid}/files/rename")
def rename_file(pid: str, body: FileRename):
    if pid in runs.RUNS:
        raise HTTPException(409, "该项目有进行中的任务，完成或停止后再重命名")
    ws = _require_workspace(pid)
    old_resolved = resolve_in_workspace(ws, body.old_path)
    new_resolved = resolve_in_workspace(ws, body.new_path)
    if old_resolved is None or new_resolved is None:
        raise HTTPException(400, "路径越界 workspace")
    if not old_resolved.is_file():
        raise HTTPException(404, "原文件不存在")
    new_rel = new_resolved.relative_to(ws.resolve()).as_posix()
    old_rel = old_resolved.relative_to(ws.resolve()).as_posix()
    if _is_dot_path(new_rel):
        raise HTTPException(400, "不支持重命名为隐藏文件")
    if new_resolved.exists() and new_resolved != old_resolved:
        raise HTTPException(409, "目标文件已存在")
    new_resolved.parent.mkdir(parents=True, exist_ok=True)
    old_resolved.rename(new_resolved)
    _touch(pid)

    seq = versions.snapshot(pid, "edit", f"重命名 {old_rel} → {new_rel}")
    return {"ok": True, "old_path": old_rel, "new_path": new_rel, "seq": seq}


@router.delete("/{pid}/files")
def delete_file(pid: str, path: str = ""):
    if pid in runs.RUNS:
        raise HTTPException(409, "该项目有进行中的任务，完成或停止后再删除")
    if not path:
        raise HTTPException(400, "请指定要删除的文件路径")
    ws = _require_workspace(pid)
    resolved = resolve_in_workspace(ws, path)
    if resolved is None:
        raise HTTPException(400, "路径越界 workspace")
    if not resolved.is_file():
        raise HTTPException(404, "文件不存在")
    rel = resolved.relative_to(ws.resolve()).as_posix()
    resolved.unlink()
    _touch(pid)

    seq = versions.snapshot(pid, "edit", f"删除文件 {rel}")
    return {"ok": True, "path": rel, "seq": seq}
