"""项目 CRUD 与详情聚合。"""

from __future__ import annotations

import io
import json
import re
import shutil
import time
import zipfile

from fastapi import APIRouter, HTTPException
from fastapi.responses import Response

from . import db, history, runs, title_gen, versions
from .config import get_settings
from .db import get_conn
from .files import list_workspace_files
from .schemas import (
    PreviewStorageUpdate,
    ProjectCreate,
    ProjectFavoriteUpdate,
    ProjectTitleRequest,
    ProjectUpdate,
    WorkspaceCreate,
    WorkspaceUpdate,
)

_PREVIEW_STORAGE_MAX_KEYS = 200
_PREVIEW_STORAGE_MAX_KEY_LEN = 256
_PREVIEW_STORAGE_MAX_BYTES = 512 * 1024
_UNSAFE_STORAGE_KEYS = frozenset({"__proto__", "constructor", "prototype"})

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
        "workspace_id": row["workspace_id"] or db.DEFAULT_WORKSPACE_ID,
        "name": row["name"],
        "mode": row["mode"],
        "model": row["model"],
        "favorited": bool(row["favorited"]),
        "auto_title": bool(row["auto_title"]) if "auto_title" in row.keys() else False,
        "has_preview": (ws / "index.html").is_file(),
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
    }


def _workspace_dict(row, project_count: int = 0) -> dict:
    return {
        "id": row["id"],
        "name": row["name"],
        "is_default": row["id"] == db.DEFAULT_WORKSPACE_ID,
        "project_count": int(project_count),
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
    }


def _ensure_workspace(conn, wid: str) -> str:
    target = (wid or "").strip() or db.DEFAULT_WORKSPACE_ID
    row = conn.execute("SELECT id FROM workspaces WHERE id = ?", (target,)).fetchone()
    if row is None:
        raise HTTPException(404, "工作区不存在")
    return target


def _safe_zip_filename(pid: str) -> str:
    cleaned = re.sub(r"[^A-Za-z0-9._-]", "_", pid) or "project"
    return f"{cleaned}.zip"


@router.get("/models")
def list_models():
    return {"models": list(get_settings().models)}


@router.get("/workspaces")
def list_workspaces():
    conn = get_conn()
    try:
        rows = conn.execute(
            "SELECT w.*, COUNT(p.id) AS project_count"
            " FROM workspaces w LEFT JOIN projects p ON p.workspace_id = w.id"
            " GROUP BY w.id"
            " ORDER BY CASE WHEN w.id = ? THEN 0 ELSE 1 END, w.created_at ASC",
            (db.DEFAULT_WORKSPACE_ID,),
        ).fetchall()
    finally:
        conn.close()
    return [_workspace_dict(r, r["project_count"]) for r in rows]


@router.post("/workspaces")
def create_workspace(body: WorkspaceCreate):
    wid = db.new_project_id()
    now = db.now_iso()
    conn = get_conn()
    try:
        conn.execute(
            "INSERT INTO workspaces(id, name, created_at, updated_at) VALUES (?, ?, ?, ?)",
            (wid, body.name, now, now),
        )
        conn.commit()
        row = conn.execute("SELECT * FROM workspaces WHERE id = ?", (wid,)).fetchone()
    finally:
        conn.close()
    return _workspace_dict(row, 0)


@router.patch("/workspaces/{wid}")
def update_workspace(wid: str, body: WorkspaceUpdate):
    conn = get_conn()
    try:
        existing = conn.execute("SELECT * FROM workspaces WHERE id = ?", (wid,)).fetchone()
        if existing is None:
            raise HTTPException(404, "工作区不存在")
        conn.execute(
            "UPDATE workspaces SET name = ?, updated_at = ? WHERE id = ?",
            (body.name, db.now_iso(), wid),
        )
        conn.commit()
        row = conn.execute(
            "SELECT w.*, COUNT(p.id) AS project_count"
            " FROM workspaces w LEFT JOIN projects p ON p.workspace_id = w.id"
            " WHERE w.id = ? GROUP BY w.id",
            (wid,),
        ).fetchone()
    finally:
        conn.close()
    return _workspace_dict(row, row["project_count"])


@router.delete("/workspaces/{wid}")
async def delete_workspace(wid: str):
    if wid == db.DEFAULT_WORKSPACE_ID:
        raise HTTPException(400, "默认工作区不可删除")
    conn = get_conn()
    try:
        existing = conn.execute("SELECT id FROM workspaces WHERE id = ?", (wid,)).fetchone()
        if existing is None:
            raise HTTPException(404, "工作区不存在")
        pids = [
            r["id"]
            for r in conn.execute("SELECT id FROM projects WHERE workspace_id = ?", (wid,)).fetchall()
        ]
    finally:
        conn.close()

    from .chat import stop_run

    for pid in pids:
        if pid in runs.RUNS:
            await stop_run(pid)

    conn = get_conn()
    try:
        conn.execute("DELETE FROM projects WHERE workspace_id = ?", (wid,))
        conn.execute("DELETE FROM workspaces WHERE id = ?", (wid,))
        conn.commit()
    finally:
        conn.close()

    settings = get_settings()
    for pid in pids:
        shutil.rmtree(settings.workspace_of(pid), ignore_errors=True)
        shutil.rmtree(settings.snapshots_of(pid), ignore_errors=True)
    return {"ok": True, "id": wid, "deleted_projects": len(pids)}


@router.get("/projects")
def list_projects(workspace_id: str | None = None):
    conn = get_conn()
    try:
        if workspace_id:
            rows = conn.execute(
                "SELECT * FROM projects WHERE workspace_id = ? ORDER BY updated_at DESC",
                (workspace_id.strip(),),
            ).fetchall()
        else:
            rows = conn.execute("SELECT * FROM projects ORDER BY updated_at DESC").fetchall()
    finally:
        conn.close()
    return [_project_dict(r) for r in rows]


@router.post("/projects")
def create_project(body: ProjectCreate):
    pid = db.new_project_id()
    now = db.now_iso()
    raw_name = (body.name or "").strip()[:80]
    auto_title = bool(body.auto_title) and not raw_name
    name = raw_name or (title_gen.DEFAULT_PROJECT_NAME if auto_title else "未命名项目")
    conn = get_conn()
    try:
        workspace_id = _ensure_workspace(conn, body.workspace_id or db.DEFAULT_WORKSPACE_ID)
        conn.execute(
            "INSERT INTO projects(id, workspace_id, name, mode, model, auto_title, created_at, updated_at)"
            " VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            (pid, workspace_id, name, body.mode, body.model, 1 if auto_title else 0, now, now),
        )
        conn.commit()
    finally:
        conn.close()
    get_settings().workspace_of(pid).mkdir(parents=True, exist_ok=True)
    return {
        "id": pid,
        "workspace_id": workspace_id,
        "name": name,
        "mode": body.mode,
        "model": body.model,
        "favorited": False,
        "auto_title": auto_title,
        "created_at": now,
        "updated_at": now,
    }


@router.patch("/projects/{pid}")
def update_project(pid: str, body: ProjectUpdate):
    conn = get_conn()
    try:
        _project_row(conn, pid)
        conn.execute(
            "UPDATE projects SET name = ?, auto_title = 0, updated_at = ? WHERE id = ?",
            (body.name, db.now_iso(), pid),
        )
        conn.commit()
        row = _project_row(conn, pid)
    finally:
        conn.close()
    return _project_dict(row)


@router.post("/projects/{pid}/title")
async def generate_project_title(pid: str, body: ProjectTitleRequest):
    """异步调用 AI 根据用户首条需求提炼简洁项目标题，并与正在运行的事件流同步。"""
    conn = get_conn()
    try:
        _project_row(conn, pid)
    finally:
        conn.close()

    await title_gen.summarize_and_update_project(
        pid,
        message=body.message,
        mode=body.mode,
        model=body.model,
        byok=body.byok,
    )

    conn = get_conn()
    try:
        row = _project_row(conn, pid)
    finally:
        conn.close()
    return _project_dict(row)


@router.delete("/projects/{pid}")
async def delete_project(pid: str):
    conn = get_conn()
    try:
        _project_row(conn, pid)
    finally:
        conn.close()

    if pid in runs.RUNS:
        from .chat import stop_run

        await stop_run(pid)

    conn = get_conn()
    try:
        conn.execute("DELETE FROM projects WHERE id = ?", (pid,))
        conn.commit()
    finally:
        conn.close()

    settings = get_settings()
    shutil.rmtree(settings.workspace_of(pid), ignore_errors=True)
    shutil.rmtree(settings.snapshots_of(pid), ignore_errors=True)
    return {"ok": True, "id": pid}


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


@router.get("/projects/{pid}/preview-storage")
def get_preview_storage(pid: str):
    conn = get_conn()
    try:
        _project_row(conn, pid)
        row = conn.execute(
            "SELECT data_json, updated_at FROM preview_storage WHERE project_id = ?",
            (pid,),
        ).fetchone()
    finally:
        conn.close()
    if row is None:
        return {"data": {}, "updated_at": 0}
    try:
        parsed = json.loads(row["data_json"] or "{}")
    except ValueError:
        parsed = {}
    if not isinstance(parsed, dict):
        parsed = {}
    clean = {
        k: v
        for k, v in parsed.items()
        if isinstance(k, str)
        and 0 < len(k) <= _PREVIEW_STORAGE_MAX_KEY_LEN
        and k not in _UNSAFE_STORAGE_KEYS
        and isinstance(v, str)
    }
    return {"data": clean, "updated_at": int(row["updated_at"] or 0)}


@router.put("/projects/{pid}/preview-storage")
def put_preview_storage(pid: str, body: PreviewStorageUpdate):
    if len(body.data) > _PREVIEW_STORAGE_MAX_KEYS:
        raise HTTPException(413, f"存储键数量超过上限（{_PREVIEW_STORAGE_MAX_KEYS}）")
    clean = {
        k: v
        for k, v in body.data.items()
        if isinstance(k, str)
        and 0 < len(k) <= _PREVIEW_STORAGE_MAX_KEY_LEN
        and k not in _UNSAFE_STORAGE_KEYS
        and isinstance(v, str)
    }
    serialized = json.dumps(clean, ensure_ascii=False)
    if len(serialized.encode("utf-8")) > _PREVIEW_STORAGE_MAX_BYTES:
        raise HTTPException(413, f"预览存储超过大小上限（{_PREVIEW_STORAGE_MAX_BYTES // 1024} KB）")
    updated_at = int(body.updated_at) if body.updated_at is not None else int(time.time() * 1000)
    conn = get_conn()
    try:
        _project_row(conn, pid)
        conn.execute(
            "INSERT INTO preview_storage(project_id, data_json, updated_at)"
            " VALUES (?, ?, ?)"
            " ON CONFLICT(project_id) DO UPDATE SET"
            " data_json = excluded.data_json, updated_at = excluded.updated_at",
            (pid, serialized, updated_at),
        )
        conn.commit()
    finally:
        conn.close()
    return {"ok": True, "updated_at": updated_at, "count": len(clean)}


@router.delete("/projects/{pid}/preview-storage")
def delete_preview_storage(pid: str):
    conn = get_conn()
    try:
        _project_row(conn, pid)
        conn.execute("DELETE FROM preview_storage WHERE project_id = ?", (pid,))
        conn.commit()
    finally:
        conn.close()
    return {"ok": True}


@router.get("/projects/{pid}")
def project_detail(pid: str):
    conn = get_conn()
    try:
        row = _project_row(conn, pid)
        # events_json 必带：刷新后前端靠它回放 Chat/Terminal；
        # 下发前裁掉界面用不到的工具读写内容（原始事件仍完整留在库里）
        messages = [
            {**dict(r), "events_json": history.compact_events(r["events_json"])}
            for r in conn.execute(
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


@router.get("/projects/{pid}/versions/{seq}")
def preview_version(pid: str, seq: int, path: str = ""):
    conn = get_conn()
    try:
        _project_row(conn, pid)
    finally:
        conn.close()
    try:
        return versions.get_version_file(pid, seq, path)
    except FileNotFoundError as exc:
        raise HTTPException(404, str(exc))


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
    except ValueError as exc:
        raise HTTPException(400, str(exc))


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
        headers={"Content-Disposition": f'attachment; filename="{_safe_zip_filename(pid)}"'},
    )
