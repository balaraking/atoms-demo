"""交付前自检引擎（verifier）、像素技能按需注入与思考模式开关单元测试（纯 stdlib unittest，零外网依赖）。"""

from __future__ import annotations

import asyncio
import dataclasses
import os
import sys
import tempfile
import types
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

if "claude_agent_sdk" not in sys.modules:
    try:
        import claude_agent_sdk  # noqa: F401
    except ImportError:
        _sdk = types.ModuleType("claude_agent_sdk")

        @dataclasses.dataclass
        class _AgentDefinition:
            description: str = ""
            prompt: str = ""
            tools: list[str] | None = None

        @dataclasses.dataclass
        class _ClaudeAgentOptions:
            cwd: str | Path | None = None
            permission_mode: str | None = None
            allowed_tools: list[str] | None = None
            disallowed_tools: list[str] | None = None
            model: str | None = None
            system_prompt: str | None = None
            setting_sources: list[str] | None = None
            max_turns: int | None = None
            effort: str | None = None
            thinking: dict | None = None
            max_thinking_tokens: int | None = None
            include_partial_messages: bool = False
            forward_subagent_text: bool = False
            include_hook_events: bool = False
            max_buffer_size: int | None = None
            agents: dict | None = None
            mcp_servers: dict | None = None
            hooks: dict | None = None
            env: dict | None = None

        _sdk.AgentDefinition = _AgentDefinition  # type: ignore[attr-defined]
        _sdk.ClaudeAgentOptions = _ClaudeAgentOptions  # type: ignore[attr-defined]
        sys.modules["claude_agent_sdk"] = _sdk

from app.agent.personas import (  # noqa: E402
    EXECUTION_RHYTHM_SUFFIX,
    PIXEL_ASSET_MASTER_PROMPT,
    get_system_prompt,
    get_team_agents,
)
from app.agent.routing import is_game_request, is_pixel_art_request  # noqa: E402
from app.config import _resolve_thinking_mode, get_settings  # noqa: E402
from app.sandbox.manager import SandboxManager  # noqa: E402
from app.sandbox.verifier import (  # noqa: E402
    audit_workspace_static,
    format_verify_for_agent,
    verify_workspace,
)


class ThinkingAndSkillGatingTests(unittest.TestCase):
    def test_thinking_mode_resolution(self) -> None:
        self.assertEqual(_resolve_thinking_mode("budget"), "budget")
        self.assertEqual(_resolve_thinking_mode("disabled"), "disabled")
        self.assertEqual(_resolve_thinking_mode("off"), "disabled")
        self.assertEqual(_resolve_thinking_mode("0"), "disabled")
        self.assertEqual(_resolve_thinking_mode("adaptive"), "adaptive")
        self.assertEqual(_resolve_thinking_mode(""), "budget")

    def test_non_pixel_game_skips_pixel_asset_master_prompt(self) -> None:
        msg = "创建一个前后端代码分离的原创数字合并小游戏「星禾育苗」。4x4苗圃，方向键移动，后端加入排名"
        self.assertTrue(is_game_request(msg, project_name="星禾育苗数字合并游戏"))
        self.assertFalse(is_pixel_art_request(msg, project_name="星禾育苗数字合并游戏"))

        prompt = get_system_prompt("engineer", game_skills=True, pixel_skills=False, pixel_palette=None)
        self.assertIn("GameDesignOS", prompt)
        self.assertNotIn("Pixel Asset Master", prompt)
        self.assertNotIn("image-rendering", prompt)
        self.assertTrue(prompt.endswith(EXECUTION_RHYTHM_SUFFIX))

    def test_pixel_game_injects_pixel_asset_master_and_palette(self) -> None:
        msg = "做一个像素风横版闯关射击游戏，PICO-8 色盘"
        self.assertTrue(is_game_request(msg))
        self.assertTrue(is_pixel_art_request(msg))

        prompt = get_system_prompt("engineer", game_skills=True, pixel_skills=True, pixel_palette="PICO-8")
        self.assertIn("Pixel Asset Master", prompt)
        self.assertIn("#FF004D", prompt)

        team_no_pixel = get_team_agents(game_skills=True, pixel_skills=False, pixel_palette=None)
        self.assertNotIn("Pixel Asset Master", team_no_pixel["alex"].prompt)
        self.assertNotIn("Pixel Asset Master", team_no_pixel["bob"].prompt)

        team_pixel = get_team_agents(game_skills=True, pixel_skills=True, pixel_palette="Sweetie 16")
        self.assertIn("Pixel Asset Master", team_pixel["alex"].prompt)
        self.assertIn("Sweetie 16", team_pixel["bob"].prompt)

    def test_execution_rhythm_includes_action_anchor_small_file_and_verify(self) -> None:
        self.assertIn("首步动作锚点", EXECUTION_RHYTHM_SUFFIX)
        self.assertIn("180 行", EXECUTION_RHYTHM_SUFFIX)
        self.assertIn("sandbox_verify", EXECUTION_RHYTHM_SUFFIX)
        self.assertTrue(PIXEL_ASSET_MASTER_PROMPT)

    def test_build_options_thinking_modes(self) -> None:
        # HookMatcher stub needed for cage import when claude_agent_sdk is stubbed
        import claude_agent_sdk as _sdk_mod
        if not hasattr(_sdk_mod, "HookMatcher"):
            @_sdk_mod.AgentDefinition.__class__ if False else dataclasses.dataclass
            class _HookMatcher:
                matcher: str = ""
                hooks: list = dataclasses.field(default_factory=list)
                timeout: float | None = None
                on_failure: str | None = None
            _sdk_mod.HookMatcher = _HookMatcher  # type: ignore[attr-defined]

        from app.agent.options import build_options

        with tempfile.TemporaryDirectory() as tmp:
            ws = Path(tmp)
            saved = {k: os.environ.get(k) for k in ("ATOMS_THINKING_MODE", "ATOMS_MAX_THINKING_TOKENS", "ATOMS_DATA_DIR")}
            os.environ["ATOMS_DATA_DIR"] = tmp
            try:
                os.environ["ATOMS_THINKING_MODE"] = "disabled"
                get_settings.cache_clear()
                opts_off = build_options("engineer", None, None, ws)
                self.assertEqual(opts_off.env["MAX_THINKING_TOKENS"], "0")
                self.assertEqual(opts_off.thinking, {"type": "disabled"})
                self.assertIsNone(opts_off.max_thinking_tokens)

                os.environ["ATOMS_THINKING_MODE"] = "adaptive"
                get_settings.cache_clear()
                opts_ad = build_options("engineer", None, None, ws)
                self.assertEqual(opts_ad.thinking, {"type": "adaptive"})

                os.environ["ATOMS_THINKING_MODE"] = "budget"
                os.environ["ATOMS_MAX_THINKING_TOKENS"] = "1024"
                get_settings.cache_clear()
                opts_b = build_options("engineer", None, None, ws)
                self.assertEqual(opts_b.env["MAX_THINKING_TOKENS"], "1024")
                self.assertEqual(opts_b.thinking, {"type": "enabled", "budget_tokens": 1024})
            finally:
                for k, v in saved.items():
                    if v is None:
                        os.environ.pop(k, None)
                    else:
                        os.environ[k] = v
                get_settings.cache_clear()


class WorkspaceVerifierTests(unittest.TestCase):
    def test_static_audit_catches_root_paths_missing_imports_and_syntax_errors(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            ws = Path(tmp)
            (ws / "frontend" / "src").mkdir(parents=True)
            (ws / "backend").mkdir(parents=True)
            (ws / "frontend" / "index.html").write_text(
                '<!doctype html><html><head>'
                '<link rel="stylesheet" href="/styles/main.css">'
                '<script type="module" src="./src/app.js"></script>'
                '</head><body><div id="app"></div></body></html>',
                encoding="utf-8",
            )
            (ws / "frontend" / "src" / "app.js").write_text(
                'import { missing } from "./nope.js";\n'
                'fetch("/api/scores");\n'
                'history.pushState({}, "", "/rank");\n',
                encoding="utf-8",
            )
            (ws / "backend" / "server.py").write_text(
                "def broken(:\n    pass\n",
                encoding="utf-8",
            )

            issues, _checks = audit_workspace_static(ws)
            codes = {i.code for i in issues if i.severity == "error"}
            self.assertIn("root_absolute_asset", codes)
            self.assertIn("missing_module_import", codes)
            self.assertIn("root_absolute_api_fetch", codes)
            self.assertIn("sandbox_history_api", codes)
            self.assertIn("py_syntax_error", codes)

    def test_static_audit_passes_clean_static_app(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            ws = Path(tmp)
            (ws / "styles").mkdir()
            (ws / "src").mkdir()
            (ws / "index.html").write_text(
                '<!doctype html><html><head><link rel="stylesheet" href="./styles/main.css"></head>'
                '<body><main><h1>Hello</h1></main><script type="module" src="./src/app.js"></script></body></html>',
                encoding="utf-8",
            )
            (ws / "styles" / "main.css").write_text("body { margin: 0; }\n", encoding="utf-8")
            (ws / "src" / "app.js").write_text(
                'document.querySelector("h1").textContent = "Ready";\n',
                encoding="utf-8",
            )

            report = asyncio.run(verify_workspace("p-static", ws, run_live=False))
            self.assertTrue(report["passed"], report)
            self.assertEqual(report["runtime_kind"], "static")
            self.assertIn("VERIFY PASSED", format_verify_for_agent(report))

    def test_live_verify_fullstack_python_project_passes_and_catches_404_assets(self) -> None:
        async def _run() -> None:
            with tempfile.TemporaryDirectory() as tmp:
                base = Path(tmp)
                ws = base / "workspaces" / "p-live"
                (ws / "backend").mkdir(parents=True)
                (ws / "frontend" / "src").mkdir(parents=True)
                (ws / "frontend" / "index.html").write_text(
                    '<!doctype html><html><head><title>Live OK</title></head>'
                    '<body><h1>Seedling</h1><script type="module" src="./src/app.js"></script></body></html>',
                    encoding="utf-8",
                )
                (ws / "frontend" / "src" / "app.js").write_text(
                    'fetch("./api/health").then(r => r.json()).then(console.log);\n',
                    encoding="utf-8",
                )
                (ws / "backend" / "server.py").write_text(
                    "import json, os\n"
                    "from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer\n"
                    "from pathlib import Path\n"
                    "FRONTEND = Path(__file__).resolve().parent.parent / 'frontend'\n"
                    "class H(BaseHTTPRequestHandler):\n"
                    "    def log_message(self, *a): pass\n"
                    "    def do_HEAD(self):\n"
                    "        self.send_response(200); self.send_header('Content-Type', 'text/html'); self.end_headers()\n"
                    "    def do_GET(self):\n"
                    "        if self.path == '/api/health':\n"
                    "            b = json.dumps({'ok': True}).encode()\n"
                    "            self.send_response(200); self.send_header('Content-Type', 'application/json'); self.end_headers(); self.wfile.write(b); return\n"
                    "        rel = 'index.html' if self.path in ('/', '') else self.path.lstrip('/')\n"
                    "        fp = (FRONTEND / rel).resolve()\n"
                    "        if fp.is_file():\n"
                    "            b = fp.read_bytes()\n"
                    "            ct = 'text/javascript' if fp.suffix == '.js' else 'text/html; charset=utf-8'\n"
                    "            self.send_response(200); self.send_header('Content-Type', ct); self.end_headers(); self.wfile.write(b); return\n"
                    "        self.send_response(404); self.end_headers()\n"
                    "ThreadingHTTPServer((os.environ.get('HOST','127.0.0.1'), int(os.environ.get('PORT','4173'))), H).serve_forever()\n",
                    encoding="utf-8",
                )

                old_data = os.environ.get("ATOMS_DATA_DIR")
                old_mode = os.environ.get("ATOMS_SANDBOX_MODE")
                os.environ["ATOMS_DATA_DIR"] = str(base)
                os.environ["ATOMS_SANDBOX_MODE"] = "subprocess"
                get_settings.cache_clear()
                mgr = SandboxManager(settings=get_settings())
                try:
                    report = await verify_workspace("p-live", ws, manager=mgr, run_live=True)
                    self.assertTrue(report["passed"], report)
                    self.assertTrue(report["live_probed"])
                    self.assertEqual(report["runtime_kind"], "python")
                    check_names = {c["name"] for c in report["checks"] if c["ok"]}
                    self.assertTrue({"sandbox_boot", "http_root", "http_assets", "http_api"}.issubset(check_names))
                finally:
                    await mgr.stop("p-live", ws, reason="test-cleanup")
                    if old_data is None:
                        os.environ.pop("ATOMS_DATA_DIR", None)
                    else:
                        os.environ["ATOMS_DATA_DIR"] = old_data
                    if old_mode is None:
                        os.environ.pop("ATOMS_SANDBOX_MODE", None)
                    else:
                        os.environ["ATOMS_SANDBOX_MODE"] = old_mode
                    get_settings.cache_clear()

        asyncio.run(_run())


if __name__ == "__main__":
    unittest.main()
