"""工作区文件读写（REST 面同样走牢笼）与文件树枚举。"""

from __future__ import annotations

from pathlib import Path

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from . import db, runs, versions
from .agent.cage import resolve_in_workspace
from .config import get_settings
from .db import get_conn

router = APIRouter(prefix="/api/projects", tags=["files"])


class FileWrite(BaseModel):
    path: str
    content: str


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
    try:
        content = resolved.read_text(encoding="utf-8")
    except UnicodeDecodeError:
        content = resolved.read_bytes().decode("utf-8", errors="replace")
    return {"path": path, "content": content}


@router.put("/{pid}/files")
def write_file(pid: str, body: FileWrite):
    if pid in runs.RUNS:
        raise HTTPException(409, "该项目有进行中的任务，完成或停止后再编辑")
    ws = _require_workspace(pid)
    resolved = resolve_in_workspace(ws, body.path)
    if resolved is None:
        raise HTTPException(400, "路径越界 workspace")
    resolved.parent.mkdir(parents=True, exist_ok=True)
    resolved.write_text(body.content, encoding="utf-8")

    conn = get_conn()
    try:
        conn.execute(
            "UPDATE projects SET updated_at = ? WHERE id = ?", (db.now_iso(), pid)
        )
        conn.commit()
    finally:
        conn.close()

    seq = versions.snapshot(pid, "edit", f"手动编辑 {body.path}")
    return {"ok": True, "path": body.path, "seq": seq}
