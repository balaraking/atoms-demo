"""预置演示项目：导出 / 导入 / 首次启动播种（spec §7）。

目的：评审只想 10 秒点看 Preview/Editor/Terminal/Versions 回滚，或日预算
熔断时，首页永远有开箱即跑的成品可看。

- 导出：项目的 DB 行（project/messages 含 events_json/versions）+ 工作区文件
  + 各版本快照 → `<seed_dir>/<pid>/`。进公开仓库前抹掉本机绝对路径。
- 导入：空库时整包落回（文件、快照、消息、版本），回滚照常可用。
- 播种只在"库中没有任何项目"时发生一次，绝不打扰评审自己的数据。
"""

from __future__ import annotations

import argparse
import json
import os
import shutil
import sys
from pathlib import Path

from . import db
from .agent.cage import resolve_in_workspace
from .agent.runner import _scrub_value
from .config import get_settings
from .files import list_workspace_files

def _default_seed_dir() -> Path:
    """种子目录：ATOMS_SEED_DIR（容器内 /app/seed）优先，否则仓库内 backend/seed/。"""
    configured = os.environ.get("ATOMS_SEED_DIR", "").strip()
    if configured:
        return Path(configured)
    return Path(__file__).resolve().parent.parent / "seed"


DEFAULT_SEED_DIR = _default_seed_dir()

_TEXT_SUFFIXES = frozenset(
    {".html", ".htm", ".js", ".mjs", ".css", ".json", ".txt", ".md", ".svg", ".xml", ".yml", ".yaml"}
)


def _scrub_text_files(root: Path, replacements: list[tuple[str, str]]) -> None:
    """把导出目录里文本文件中的本机绝对路径抹成相对形式（种子会进公开仓库）。"""
    if not root.is_dir():
        return
    for path in root.rglob("*"):
        if path.is_file() and path.suffix.lower() in _TEXT_SUFFIXES:
            try:
                text = path.read_text(encoding="utf-8")
            except (UnicodeDecodeError, OSError):
                continue
            scrubbed = _scrub_value(text, replacements)
            if scrubbed != text:
                path.write_text(scrubbed, encoding="utf-8")


def _rows(conn, sql: str, pid: str) -> list[dict]:
    return [dict(r) for r in conn.execute(sql, (pid,)).fetchall()]


def export_project(pid: str, seed_dir: Path | None = None) -> Path:
    """把一个项目导出为种子目录，返回目录路径。"""
    seed_dir = seed_dir or DEFAULT_SEED_DIR
    settings = get_settings()
    conn = db.get_conn()
    try:
        row = conn.execute("SELECT * FROM projects WHERE id=?", (pid,)).fetchone()
        if row is None:
            raise LookupError(f"项目 {pid} 不存在")
        project = dict(row)
        messages = _rows(conn, "SELECT * FROM messages WHERE project_id=? ORDER BY id", pid)
        versions = _rows(conn, "SELECT * FROM versions WHERE project_id=? ORDER BY seq", pid)
    finally:
        conn.close()

    # 自增 id 由导入方重新分配；events_json/manifest_json 保持字符串原样
    for m in messages:
        m.pop("id", None)
    for v in versions:
        v.pop("id", None)

    payload = {
        "format": 1,
        "project": project,
        "messages": messages,
        "versions": versions,
    }
    # 种子进公开仓库：抹掉本机绝对路径（旧数据可能带）
    scrub = [(str(settings.workspace_of(pid)), "."), (str(settings.data_dir), ".")]
    payload = _scrub_value(payload, scrub)

    dest = seed_dir / pid
    dest.mkdir(parents=True, exist_ok=True)
    (dest / "project.json").write_text(
        json.dumps(payload, ensure_ascii=False, indent=1), encoding="utf-8"
    )

    ws = settings.workspace_of(pid)
    ws_dest = dest / "workspace"
    if ws_dest.exists():
        shutil.rmtree(ws_dest)
    for rel in list_workspace_files(ws):  # 点开头与符号链接不导出
        target = ws_dest / rel
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(ws / rel, target)

    snaps_dest = dest / "snapshots"
    if snaps_dest.exists():
        shutil.rmtree(snaps_dest)
    for v in versions:
        seq = v["seq"]
        src = settings.snapshots_of(pid) / f"v{seq}"
        if src.is_dir():
            shutil.copytree(src, snaps_dest / f"v{seq}")
    # 文本文件内容里也可能带本机路径（如生成的 README 写了绝对路径）
    _scrub_text_files(ws_dest, scrub)
    _scrub_text_files(snaps_dest, scrub)
    return dest


def _copy_tree_files(src_root: Path, dst_root: Path, ws_for_guard: Path) -> None:
    dst_root.mkdir(parents=True, exist_ok=True)
    for path in sorted(src_root.rglob("*")):
        if not path.is_file() or path.is_symlink():
            continue
        rel = path.relative_to(src_root).as_posix()
        if resolve_in_workspace(ws_for_guard, rel) is None:
            continue  # 种子数据带越界路径：拒绝落盘
        if any(part.startswith(".") for part in Path(rel).parts):
            continue
        target = dst_root / rel
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(path, target)


def import_all(seed_dir: Path | None = None) -> list[str]:
    """把种子目录下的所有项目导入当前库（已存在的跳过），返回导入的 pid。"""
    seed_dir = seed_dir or DEFAULT_SEED_DIR
    if not seed_dir.is_dir():
        return []
    settings = get_settings()
    imported: list[str] = []
    for entry in sorted(seed_dir.iterdir()):
        manifest = entry / "project.json"
        if not entry.is_dir() or not manifest.is_file():
            continue  # 容忍杂物目录
        try:
            data = json.loads(manifest.read_text(encoding="utf-8"))
            project = data["project"]
            pid = str(project["id"])
            messages = data.get("messages") or []
            versions = data.get("versions") or []
        except (KeyError, TypeError, ValueError):
            continue  # 容忍坏种子

        conn = db.get_conn()
        try:
            if conn.execute("SELECT 1 FROM projects WHERE id=?", (pid,)).fetchone():
                continue
            conn.execute(
                "INSERT INTO projects(id, name, mode, model, created_at, updated_at)"
                " VALUES (?, ?, ?, ?, ?, ?)",
                (
                    pid,
                    project.get("name") or pid,
                    project.get("mode") or "engineer",
                    project.get("model"),
                    project.get("created_at") or db.now_iso(),
                    project.get("updated_at") or db.now_iso(),
                ),
            )
            for m in messages:
                conn.execute(
                    "INSERT INTO messages(project_id, role, content, events_json, cost_usd,"
                    " duration_ms, usage_json, model, created_at)"
                    " VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                    (
                        pid,
                        m.get("role") or "assistant",
                        m.get("content") or "",
                        m.get("events_json") or "[]",
                        m.get("cost_usd"),
                        m.get("duration_ms"),
                        m.get("usage_json"),
                        m.get("model"),
                        m.get("created_at") or db.now_iso(),
                    ),
                )
            for v in versions:
                conn.execute(
                    "INSERT INTO versions(project_id, seq, summary, source, manifest_json, created_at)"
                    " VALUES (?, ?, ?, ?, ?, ?)",
                    (
                        pid,
                        int(v["seq"]),
                        v.get("summary"),
                        v.get("source") or "generate",
                        v.get("manifest_json"),
                        v.get("created_at") or db.now_iso(),
                    ),
                )
            conn.commit()
        finally:
            conn.close()

        ws = settings.workspace_of(pid)
        ws.mkdir(parents=True, exist_ok=True)
        ws_src = entry / "workspace"
        if ws_src.is_dir():
            _copy_tree_files(ws_src, ws, ws)
        snaps_src = entry / "snapshots"
        if snaps_src.is_dir():
            for vdir in sorted(snaps_src.iterdir()):
                if vdir.is_dir():
                    shutil.copytree(vdir, settings.snapshots_of(pid) / vdir.name, dirs_exist_ok=True)
        imported.append(pid)
    return imported


def seed_if_empty(seed_dir: Path | None = None) -> list[str]:
    """库中没有任何项目时播种一次；之后绝不打扰（评审自己的数据优先）。"""
    seed_dir = seed_dir or DEFAULT_SEED_DIR
    if not seed_dir.is_dir():
        return []
    conn = db.get_conn()
    try:
        if conn.execute("SELECT 1 FROM projects LIMIT 1").fetchone() is not None:
            return []
    finally:
        conn.close()
    return import_all(seed_dir)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="预置演示项目导出/导入")
    sub = parser.add_subparsers(dest="cmd", required=True)
    p_export = sub.add_parser("export", help="导出一个项目为种子")
    p_export.add_argument("pid")
    p_export.add_argument("--dest", type=Path, default=DEFAULT_SEED_DIR)
    p_import = sub.add_parser("import", help="把种子导入当前库")
    p_import.add_argument("--from", dest="src", type=Path, default=DEFAULT_SEED_DIR)
    args = parser.parse_args(argv)

    from .config import load_env_file

    load_env_file()
    db.init()
    if args.cmd == "export":
        dest = export_project(args.pid, seed_dir=args.dest)
        print(f"exported → {dest}")
        return 0
    imported = import_all(args.src)
    print(f"imported: {imported}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
