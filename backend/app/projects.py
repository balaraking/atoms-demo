"""项目 CRUD 与详情聚合。"""

from __future__ import annotations

import io
import zipfile

from fastapi import APIRouter, HTTPException
from fastapi.responses import Response

from . import db, runs, versions
from .config import get_settings
from .db import get_conn
from .files import list_workspace_files
from .schemas import ProjectCreate, ProjectFavoriteUpdate

router = APIRouter(prefix="/api", tags=["projects"])


def _project_row(conn, pid: str):
    row = conn.execute("SELECT * FROM projects WHERE id = ?", (pid,)).fetchone()
    if row is None:
        raise HTTPException(404, "项目不存在")
    return row


def _project_dict(row) -> dict:
    ws = get_settings().workspace_of(row["id"])
    return {
        "id": row["id"],
        "name": row["name"],
        "mode": row["mode"],
        "model": row["model"],
        "favorited": bool(row["favorited"]),
        "has_preview": (ws / "index.html").is_file(),
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
    }


@router.get("/models")
def list_models():
    return {"models": list(get_settings().models)}


@router.get("/projects")
def list_projects():
    conn = get_conn()
    try:
        rows = conn.execute("SELECT * FROM projects ORDER BY updated_at DESC").fetchall()
    finally:
        conn.close()
    return [_project_dict(r) for r in rows]


@router.post("/projects")
def create_project(body: ProjectCreate):
    pid = db.new_project_id()
    now = db.now_iso()
    name = (body.name or "").strip() or "未命名项目"
    conn = get_conn()
    try:
        conn.execute(
            "INSERT INTO projects(id, name, mode, model, created_at, updated_at)"
            " VALUES (?, ?, ?, ?, ?, ?)",
            (pid, name, body.mode, body.model, now, now),
        )
        conn.commit()
    finally:
        conn.close()
    get_settings().workspace_of(pid).mkdir(parents=True, exist_ok=True)
    return {
        "id": pid, "name": name, "mode": body.mode, "model": body.model,
        "favorited": False, "created_at": now, "updated_at": now,
    }


@router.patch("/projects/{pid}/favorite")
def update_project_favorite(pid: str, body: ProjectFavoriteUpdate):
    conn = get_conn()
    try:
        _project_row(conn, pid)
        conn.execute(
            "UPDATE projects SET favorited = ? WHERE id = ?",
            (1 if body.favorited else 0, pid),
        )
        conn.commit()
        row = _project_row(conn, pid)
    finally:
        conn.close()
    return _project_dict(row)


@router.get("/projects/{pid}")
def project_detail(pid: str):
    conn = get_conn()
    try:
        row = _project_row(conn, pid)
        # events_json 必带：刷新后前端靠它回放 Chat/Terminal
        messages = [
            dict(r) for r in conn.execute(
                "SELECT id, role, content, events_json, cost_usd, duration_ms, usage_json,"
                " model, created_at"
                " FROM messages WHERE project_id = ? ORDER BY id",
                (pid,),
            ).fetchall()
        ]
    finally:
        conn.close()
    ws = get_settings().workspace_of(pid)
    files = list_workspace_files(ws) if ws.is_dir() else []
    return {
        "project": _project_dict(row),
        "messages": messages,
        "versions": versions.list_versions(pid),
        "files": files,
        "run": runs.run_status(pid),
    }


@router.get("/projects/{pid}/run")
def project_run_status(pid: str):
    """轮询专用：只回运行状态，不带消息/事件（3s 轮询不重复下载历史）。"""
    conn = get_conn()
    try:
        _project_row(conn, pid)
    finally:
        conn.close()
    return runs.run_status(pid)


@router.post("/projects/{pid}/versions/{seq}/restore")
def restore_version(pid: str, seq: int):
    if pid in runs.RUNS:
        raise HTTPException(409, "该项目有进行中的任务，完成或停止后再回滚")
    conn = get_conn()
    try:
        _project_row(conn, pid)
    finally:
        conn.close()
    try:
        return versions.restore(pid, seq)
    except FileNotFoundError as exc:
        raise HTTPException(404, str(exc))


@router.get("/projects/{pid}/export")
def export_project(pid: str):
    conn = get_conn()
    try:
        _project_row(conn, pid)
    finally:
        conn.close()
    ws = get_settings().workspace_of(pid)
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        if ws.is_dir():
            for rel in list_workspace_files(ws):
                zf.write(ws / rel, rel)
    return Response(
        content=buf.getvalue(),
        media_type="application/zip",
        headers={"Content-Disposition": f'attachment; filename="{pid}.zip"'},
    )
