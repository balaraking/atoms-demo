"""项目标题 AI 总结与清洗逻辑单元测试（兼容 unittest 与 pytest）。"""

from __future__ import annotations

import asyncio
import importlib.util
import io
import json
import sqlite3
import sys
import tempfile
import types
import unittest
import urllib.error
from pathlib import Path
from types import ModuleType
from unittest import mock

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

_TITLE = "星禾育苗数字合并游戏"


class _ReasoningGateway:
    """模拟“默认开启思考”的推理模型网关（响应结构取自真实网关的实测响应）。

    思考过程先消耗 max_tokens：预算被思考耗尽时响应里只有 thinking 块、正文为空。
    honors_thinking_flag=False 模拟忽略 thinking 参数的网关；rejects_thinking_field=True
    模拟按严格 schema 校验、遇到不认识的字段就返回 400 的网关；openai_only=True 模拟
    只暴露 /v1/chat/completions 的网关。
    """

    def __init__(
        self,
        *,
        thinking_tokens: int = 160,
        answers: list[str] | None = None,
        honors_thinking_flag: bool = True,
        rejects_thinking_field: bool = False,
        openai_only: bool = False,
    ) -> None:
        self.thinking_tokens = thinking_tokens
        self.answers = answers or [_TITLE]
        self.honors_thinking_flag = honors_thinking_flag
        self.rejects_thinking_field = rejects_thinking_field
        self.openai_only = openai_only
        self.requests: list[tuple[str, dict]] = []

    def __call__(self, url: str, headers: dict, payload: dict, timeout: float) -> dict:
        is_openai = url.endswith("/chat/completions")
        if self.openai_only and not is_openai:
            raise urllib.error.HTTPError(url, 404, "Not Found", None, io.BytesIO(b""))
        if self.rejects_thinking_field and "thinking" in payload:
            body = json.dumps(
                {"error": {"type": "invalid_request_error", "message": "Unrecognized request argument supplied: thinking"}}
            ).encode()
            raise urllib.error.HTTPError(url, 400, "Bad Request", None, io.BytesIO(body))
        self.requests.append((url, payload))
        answer = self.answers[min(len(self.requests), len(self.answers)) - 1]

        thinking_off = not is_openai and self.honors_thinking_flag and payload.get("thinking") == {"type": "disabled"}
        if is_openai:
            reasoning = 0 if thinking_off else self.thinking_tokens
            exhausted = payload["max_tokens"] <= reasoning
            content = "" if exhausted else answer
            finish = "length" if exhausted else "stop"
            return {
                "id": "chatcmpl-test",
                "object": "chat.completion",
                "model": payload["model"],
                "choices": [{"index": 0, "message": {"role": "assistant", "content": content}, "finish_reason": finish}],
                "usage": {
                    "prompt_tokens": 243,
                    "completion_tokens": min(payload["max_tokens"], reasoning + len(content)),
                    "total_tokens": 243 + min(payload["max_tokens"], reasoning + len(content)),
                    "completion_tokens_details": {"reasoning_tokens": min(payload["max_tokens"], reasoning)},
                },
            }

        blocks = [] if thinking_off else [{"type": "thinking", "thinking": "先提炼核心主题……"}]
        exhausted = payload["max_tokens"] <= (0 if thinking_off else self.thinking_tokens)
        text = "" if exhausted else answer
        blocks.append({"type": "text", "text": text})
        output_tokens = (0 if thinking_off else self.thinking_tokens) + len(text)
        return {
            "id": "msg_test",
            "type": "message",
            "role": "assistant",
            "model": payload["model"],
            "content": blocks,
            "stop_reason": "max_tokens" if exhausted else "end_turn",
            "stop_sequence": None,
            "usage": {
                "input_tokens": 243,
                "output_tokens": output_tokens if not exhausted else payload["max_tokens"],
                "cache_creation_input_tokens": 0,
                "cache_read_input_tokens": 0,
            },
        }


class TestTitleLlmCall(unittest.TestCase):
    """标题请求面对“默认开启思考”的推理模型时的行为。

    回归背景：请求只给 48 个输出 token，推理模型的思考先把额度耗尽，正文为空，
    于是标题静默退化成本地兜底的截句。
    """

    def _call(self, gateway: _ReasoningGateway) -> tuple[str | None, dict | None]:
        settings = types.SimpleNamespace(
            anthropic_auth_token="test-token",
            anthropic_base_url="https://gateway.example/v1",
            models=("test-model",),
            daily_token_budget=10_000,
        )
        with (
            mock.patch.object(title_gen, "get_settings", lambda: settings),
            mock.patch.object(title_gen.db, "today", lambda: "2026-12-30"),
            mock.patch.object(title_gen.db, "daily_tokens", lambda day: 0),
            mock.patch.object(title_gen, "_http_post_json", gateway),
        ):
            return title_gen._call_llm_sync("做一个数字合并小游戏", None, None, None)

    def test_disables_thinking_so_reasoning_model_answers_in_one_request(self):
        gateway = _ReasoningGateway()

        text, _ = self._call(gateway)

        self.assertEqual(text, _TITLE)
        self.assertEqual(len(gateway.requests), 1)

    def test_asks_model_to_shorten_a_title_over_the_limit(self):
        # 模型数不准字数：标题 11 个字时应交给模型改短，而不是在代码里硬截成半截话
        gateway = _ReasoningGateway(
            thinking_tokens=0, answers=["魂斗罗雪地堡垒射击游戏", "魂斗罗射击游戏"]
        )

        text, usage = self._call(gateway)

        self.assertEqual(text, "魂斗罗射击游戏")
        self.assertEqual(len(gateway.requests), 2)
        self.assertIn("魂斗罗雪地堡垒射击游戏", gateway.requests[1][1]["messages"][0]["content"])
        self.assertEqual(usage["output_tokens"], 11 + 7)  # 两次请求的用量都计入预算

    def test_does_not_ask_to_shorten_a_title_within_the_limit(self):
        gateway = _ReasoningGateway(thinking_tokens=0, answers=["2026 Q1产品路线图"])

        text, _ = self._call(gateway)

        self.assertEqual(text, "2026 Q1产品路线图")
        self.assertEqual(len(gateway.requests), 1)

    def test_retries_with_room_to_think_when_gateway_ignores_thinking_flag(self):
        gateway = _ReasoningGateway(honors_thinking_flag=False)

        text, _ = self._call(gateway)

        self.assertEqual(text, _TITLE)
        self.assertEqual(len(gateway.requests), 2)

    def test_retries_without_thinking_field_when_gateway_rejects_it(self):
        gateway = _ReasoningGateway(rejects_thinking_field=True)

        text, _ = self._call(gateway)

        self.assertEqual(text, _TITLE)
        self.assertEqual(len(gateway.requests), 1)

    def test_openai_compatible_gateway_leaves_room_for_reasoning_tokens(self):
        gateway = _ReasoningGateway(openai_only=True)

        text, _ = self._call(gateway)

        self.assertEqual(text, _TITLE)
        self.assertEqual(len(gateway.requests), 1)


class TestTitleGenPureHelpers(unittest.TestCase):
    def test_clean_generated_title_strips_quotes_prefixes_and_punctuation(self):
        self.assertEqual(
            title_gen.clean_generated_title("标题：《魂斗罗像素射击游戏》！"),
            "魂斗罗像素射击游戏",
        )
        self.assertEqual(
            title_gen.clean_generated_title('Title: "Personal Finance Dashboard."\n更多说明'),
            "Personal Finance Dashboard",
        )
        self.assertEqual(
            title_gen.clean_generated_title("**「阿勒泰7日游规划演示」**。"),
            "阿勒泰7日游规划演示",
        )
        self.assertEqual(title_gen.clean_generated_title("   \n  "), "")

    def test_clean_generated_title_respects_boundaries(self):
        long_en = "Interactive Realtime Collaborative Whiteboard Workspace For Product Teams Worldwide"
        cleaned = title_gen.clean_generated_title(long_en)
        self.assertLessEqual(len(cleaned), 48)
        self.assertFalse(cleaned.endswith(" "))
        self.assertNotIn("Workspac", cleaned.split()[-1])  # 不在单词中间硬截断

    def test_clean_generated_title_caps_chinese_title_at_ten_chars(self):
        self.assertEqual(title_gen.clean_generated_title("星禾育苗数字合并游戏在线版"), "星禾育苗数字合并游戏")
        # 中英混排：连续的字母/数字串（如 “Vue3”）整体算 1 个字，这里是 9 个字，不应被截断
        self.assertEqual(title_gen.clean_generated_title("个人Vue3待办清单应用"), "个人Vue3待办清单应用")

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

    def test_fallback_does_not_cut_a_long_clause_mid_phrase(self):
        # 首句没有可断句的标点且去客套词后仍超长：硬截 20 字会得到半截话，宁可退回默认名
        self.assertEqual(
            title_gen.fallback_summarize_title(
                "请用 Vue 3 组件和响应式状态创建可直接操作的原创数字合并小游戏「星禾育苗」。"
                "自行设计画面与交互布局。4×4 苗圃初始有两个数字，方向键移动，相邻同值相加。"
            ),
            "新项目",
        )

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
