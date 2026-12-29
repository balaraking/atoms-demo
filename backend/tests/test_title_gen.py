"""项目标题 AI 总结与清洗逻辑单元测试（兼容 unittest 与 pytest）。"""

from __future__ import annotations

import asyncio
import importlib.util
import sqlite3
import sys
import tempfile
import unittest
from pathlib import Path
from types import ModuleType

_BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(_BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(_BACKEND_DIR))


def _load_pure_title_gen_helpers():
    """在最小化环境（无 fastapi/pydantic）下也能直接单测纯函数，有完整依赖时直接导入 app.title_gen。"""
    try:
        from app import title_gen  # type: ignore

        return title_gen
    except ImportError:
        # 注入轻量占位模块以加载纯函数逻辑
        pkg = ModuleType("app")
        pkg.__path__ = [str(_BACKEND_DIR / "app")]  # type: ignore[attr-defined]
        sys.modules.setdefault("app", pkg)
        for sub in ("db", "gateway", "runs", "config", "schemas"):
            m = ModuleType(f"app.{sub}")
            if sub == "config":
                m.get_settings = lambda: None  # type: ignore[attr-defined]
            if sub == "schemas":
                class ByokConfig:  # type: ignore
                    pass
                m.ByokConfig = ByokConfig  # type: ignore[attr-defined]
            sys.modules.setdefault(f"app.{sub}", m)
        spec = importlib.util.spec_from_file_location(
            "app.title_gen", _BACKEND_DIR / "app" / "title_gen.py"
        )
        assert spec and spec.loader
        mod = importlib.util.module_from_spec(spec)
        sys.modules["app.title_gen"] = mod
        spec.loader.exec_module(mod)
        return mod


title_gen = _load_pure_title_gen_helpers()


class TestTitleGenPureHelpers(unittest.TestCase):
    def test_clean_generated_title_strips_quotes_prefixes_and_punctuation(self):
        self.assertEqual(
            title_gen.clean_generated_title("标题：《魂斗罗第一关像素射击游戏》！"),
            "魂斗罗第一关像素射击游戏",
        )
        self.assertEqual(
            title_gen.clean_generated_title('Title: "Personal Finance Dashboard."\n更多说明'),
            "Personal Finance Dashboard",
        )
        self.assertEqual(
            title_gen.clean_generated_title("**「阿勒泰7天游行程规划演示」**。"),
            "阿勒泰7天游行程规划演示",
        )
        self.assertEqual(title_gen.clean_generated_title("   \n  "), "")

    def test_clean_generated_title_respects_boundaries(self):
        long_en = "Interactive Realtime Collaborative Whiteboard Workspace For Product Teams Worldwide"
        cleaned = title_gen.clean_generated_title(long_en)
        self.assertLessEqual(len(cleaned), 48)
        self.assertFalse(cleaned.endswith(" "))
        self.assertNotIn("Workspac", cleaned.split()[-1])  # 不在单词中间硬截断

    def test_fallback_summarize_title_removes_fillers_and_mentions(self):
        self.assertEqual(
            title_gen.fallback_summarize_title(
                "@alex 请帮我做一个经典的魂斗罗第一关像素射击游戏，要有雪地堡垒场景和Boss战，谢谢！"
            ),
            "经典的魂斗罗第一关像素射击游戏",
        )
        self.assertEqual(
            title_gen.fallback_summarize_title("去阿勒泰7天游玩的行程规划", mode="slides"),
            "去阿勒泰7天游玩的行程规划",
        )
        self.assertEqual(
            title_gen.fallback_summarize_title("2026年Q1产品路线图", mode="slides"),
            "2026年Q1产品路线图演示",
        )
        self.assertEqual(
            title_gen.fallback_summarize_title(
                "Please help me build a modern SaaS analytics dashboard for revenue tracking, thanks!"
            ),
            "Modern SaaS analytics dashboard for revenue",
        )
        self.assertEqual(title_gen.fallback_summarize_title("   "), "新项目")

    def test_url_resolvers_handle_trailing_slash_and_v1(self):
        self.assertEqual(
            title_gen.resolve_anthropic_messages_url("https://api.example.com/"),
            "https://api.example.com/v1/messages",
        )
        self.assertEqual(
            title_gen.resolve_anthropic_messages_url("https://api.example.com/v1"),
            "https://api.example.com/v1/messages",
        )
        self.assertEqual(
            title_gen.resolve_openai_chat_url("https://api.example.com/v1/"),
            "https://api.example.com/v1/chat/completions",
        )

    def test_extract_text_from_anthropic_and_openai_payloads(self):
        anthropic_resp = {
            "content": [
                {"type": "thinking", "thinking": "let me think..."},
                {"type": "text", "text": "像素魂斗罗第一关"},
            ]
        }
        self.assertEqual(title_gen.extract_text_from_llm_payload(anthropic_resp), "像素魂斗罗第一关")

        openai_resp = {
            "choices": [{"message": {"role": "assistant", "content": "SaaS Revenue Dashboard"}}]
        }
        self.assertEqual(title_gen.extract_text_from_llm_payload(openai_resp), "SaaS Revenue Dashboard")


if __name__ == "__main__":
    unittest.main()
