"""项目标题异步 AI 总结：根据用户首条需求生成简洁标题，写入数据库并广播到实时事件流。

设计要点：
- 零新增三方依赖：直接用标准库 urllib.request 走后台线程请求 Anthropic /v1/messages
  （遇到 404/405 时自动兼容 OpenAI /v1/chat/completions），耗时约 0.5~1.5s，不阻塞主 Agent。
- 并发去重：同一项目只发一次 LLM 摘要请求（/title 端点与 /chat 兜底共享 _INFLIGHT）。
- 防覆盖用户手动命名：仅更新 auto_title = 1 的项目；用户手动重命名会将 auto_title 置 0。
- 安全与预算：BYOK 路径复用 gateway SSRF 校验；非 BYOK 遵守日 token 预算并计入用量；
  绝不把 token/密钥写入日志、数据库或 SSE 事件。
"""

from __future__ import annotations

import asyncio
import json
import re
import sys
import time
import urllib.error
import urllib.request
from dataclasses import dataclass, field
from typing import Any, Callable

from . import db, gateway, runs
from .config import get_settings
from .schemas import ByokConfig

# 测试注入点；签名: (message, mode, model, byok_dict) -> tuple[str | None, dict | None]
CALL_LLM_FN: Callable[..., tuple[str | None, dict | None]] | None = None

DEFAULT_PROJECT_NAME = "新项目"
TITLE_TIMEOUT_SECONDS = 12.0
_MAX_INPUT_CHARS = 800
# 标题正文很短，但推理模型默认先输出思考，思考同样占用 max_tokens：
# 额度太小时会被思考耗尽，正文为空。首选关闭思考；网关拒绝或忽略 thinking 参数时，
# 放开思考并给足额度重试一次。
_TITLE_MAX_TOKENS = 48
_TITLE_MAX_TOKENS_WITH_THINKING = 2048
# 标题字数上限（“字”的数法见 _title_units）：中文 10 个字，英文 5 个词
_MAX_CJK_TITLE_CHARS = 10
_MAX_LATIN_TITLE_WORDS = 5
_MAX_LATIN_TITLE_CHARS = 48
# 本地兜底只会截取原句、不会改写，压不到 10 个字以内，沿用较宽的上限
_FALLBACK_MAX_CJK_TITLE_CHARS = 20

TITLE_SYSTEM_PROMPT = (
    "你是一个项目标题生成器。请根据用户的需求描述，起一个简洁、准确、自然的项目标题。\n"
    "规则：\n"
    "1. 与用户输入语言保持一致（中文输入输出中文标题，英文输入输出英文标题）。\n"
    "2. 标题要短：中文不超过 10 个字，英文不超过 5 个词。只保留最能识别这个项目的词，去掉修饰语和技术细节。\n"
    "3. 输出前数一下字数：超过 10 个字就再删掉修饰语，直到不超过 10 个字。\n"
    "4. 去掉客套词（如“请帮我”“我想做一个”“能不能”等）和结尾标点。\n"
    "5. 只输出标题本身，不要加引号、书名号、前缀（如“标题：”）或任何解释。\n"
    "示例：\n"
    "需求：帮我做一个待办清单应用，支持拖拽排序、分类筛选和本地存储\n"
    "标题：待办清单应用\n"
    "需求：做一个经典的魂斗罗第一关像素射击游戏，要有雪地堡垒场景和Boss战\n"
    "标题：魂斗罗射击游戏"
)

_SHORTEN_TITLE_SYSTEM_PROMPT = (
    "用户觉得下面的项目标题太长。请换一个更短的标题，保留最能识别这个项目的信息。\n"
    "规则：\n"
    "1. 新标题不超过 10 个字，英文不超过 5 个词（连续的字母或数字算 1 个字）。\n"
    "2. 与原标题语言一致，只输出新标题本身，不要加引号、前缀或任何解释。"
)

_CJK_RE = re.compile(r"[\u3400-\u9fff\uf900-\ufaff]")
# “字”的数法：一个汉字（或其他单个字符）算 1 个字；连续的字母/数字串（如 “Vue3”“Q1”）整体算 1 个字
_TITLE_UNIT_RE = re.compile(r"[A-Za-z0-9]+(?:[.+#][A-Za-z0-9]+)*|\s+|.")
_MENTION_RE = re.compile(r"(?:^|\s)@[A-Za-z][A-Za-z0-9_-]{1,24}(?=\s|$)")
_PREFIX_LABEL_RE = re.compile(
    r"^(?:项目标题|项目名称|项目名|标题|题目|主题|名称|Title|Project\s*Title|Project\s*Name|Name|Summary)\s*[:：\-—]\s*",
    re.IGNORECASE,
)
_WRAPPING_PAIRS = (
    ('"', '"'),
    ("'", "'"),
    ("“", "”"),
    ("‘", "’"),
    ("「", "」"),
    ("『", "』"),
    ("《", "》"),
    ("【", "】"),
    ("(", ")"),
    ("（", "）"),
)
_TRAILING_PUNCT_RE = re.compile(r"[\s。\.！!？\?，,；;：:、…~·\-—]+$")
_CN_FILLER_PREFIX_RE = re.compile(
    r"^(?:"
    r"你好[，,\s]*|您好[，,\s]*|嗨[，,\s]*|哈喽[，,\s]*|"
    r"麻烦(?:你|帮我)?|请(?:你)?(?:帮我|帮忙)?|帮我|帮忙|给我|替我|"
    r"我想(?:要)?|我要|"
    r"能(?:不能|否)(?:帮我)?|可以(?:帮我)?|"
    r"请用[A-Za-z0-9\s\+\#\.\-]{1,24}(?:帮我)?|"
    r"用[A-Za-z0-9\s\+\#\.\-]{1,24}(?:帮我)?|"
    r"(?:做|建|写|生成|创建|开发|设计|制作)(?:一个|一款|一份|一套|个)"
    r")+"
)
_CN_FILLER_SUFFIX_RE = re.compile(
    r"(?:谢谢(?:大家|你)?|感谢|拜托了?|一下|吧|呀|呢|哦|哈|呗)+$"
)
_EN_FILLER_PREFIX_RE = re.compile(
    r"^(?:(?:hi|hello|hey)[,!\s]+|"
    r"(?:please|pls)\s+|"
    r"(?:can|could|would)\s+you\s+(?:please\s+)?|"
    r"(?:help\s+me\s+(?:to\s+)?)|"
    r"(?:i\s+(?:want|would\s+like|need)\s+(?:you\s+)?to\s+)|"
    r"(?:build|create|make|generate|design|write)\s+(?:me\s+)?(?:a|an)\s+)+",
    re.IGNORECASE,
)
_EN_FILLER_SUFFIX_RE = re.compile(r"(?:,?\s*(?:please|thanks|thank\s+you))+$", re.IGNORECASE)


@dataclass
class _InflightTitle:
    task: asyncio.Task[str | None]
    buses: list[Any] = field(default_factory=list)


_INFLIGHT: dict[str, _InflightTitle] = {}


def _has_cjk(text: str) -> bool:
    return bool(_CJK_RE.search(text))


def _title_units(text: str) -> list[str]:
    return _TITLE_UNIT_RE.findall(text)


def _title_length(text: str) -> int:
    """标题的字数：含中文时按 _title_units 计，英文按词数计。"""
    return len(_title_units(text)) if _has_cjk(text) else len(text.split())


def _title_limit(text: str) -> int:
    return _MAX_CJK_TITLE_CHARS if _has_cjk(text) else _MAX_LATIN_TITLE_WORDS


def _trim_at_boundary(text: str, max_len: int) -> str:
    if _has_cjk(text):
        units = _title_units(text)
        if len(units) > max_len:
            text = "".join(units[:max_len]).rstrip("，,、；;：:的了和与及 ")
        return text
    if len(text) <= max_len:
        return text
    cut = text[:max_len]
    last_space = cut.rfind(" ")
    if last_space >= max_len // 2:
        cut = cut[:last_space]
    return cut.rstrip(" ,;:-")


def _normalize_generated_title(raw: str | None) -> str:
    """整理模型输出的标题：去引号、前缀、Markdown 包裹、换行和尾标点，不限制长度。"""
    if not isinstance(raw, str):
        return ""
    lines = [ln.strip() for ln in raw.splitlines() if ln.strip()]
    if not lines:
        return ""
    text = lines[0]
    # 去掉 Markdown 标题/加粗/代码包裹
    text = re.sub(r"^#+\s*", "", text)
    text = text.replace("**", "").replace("__", "").replace("`", "").strip()
    text = _PREFIX_LABEL_RE.sub("", text).strip()
    text = _TRAILING_PUNCT_RE.sub("", text).strip()

    changed = True
    while changed and len(text) >= 2:
        changed = False
        for left, right in _WRAPPING_PAIRS:
            if text.startswith(left) and text.endswith(right):
                inner = text[len(left) : -len(right)].strip()
                if inner:
                    text = _TRAILING_PUNCT_RE.sub("", inner).strip()
                    changed = True
                    break

    text = _PREFIX_LABEL_RE.sub("", text).strip()
    text = re.sub(r"\s+", " ", text).strip()
    return _TRAILING_PUNCT_RE.sub("", text).strip()


def clean_generated_title(raw: str | None, max_cjk_chars: int = _MAX_CJK_TITLE_CHARS) -> str:
    """清洗模型输出的标题：整理格式，并限制在字数上限内（最后手段的截断，按“字”的边界）。"""
    text = _normalize_generated_title(raw)
    if not text:
        return ""
    limit = max_cjk_chars if _has_cjk(text) else _MAX_LATIN_TITLE_CHARS
    text = _trim_at_boundary(text, limit)
    return _TRAILING_PUNCT_RE.sub("", text).strip()


def fallback_summarize_title(message: str | None, mode: str | None = None) -> str:
    """网关不可达或 AI 失败时的本地启发式摘要（去客套词与 @ 提及，按语意边界收敛）。"""
    raw = (message or "").strip()
    if not raw:
        return DEFAULT_PROJECT_NAME

    # 移除 @agent 提及和视觉风格附加段
    cleaned = raw.split("\n\n视觉风格偏好：", 1)[0]
    cleaned = cleaned.split("\n\n参考模板", 1)[0]
    cleaned = _MENTION_RE.sub(" ", cleaned)
    first_line = next((ln.strip() for ln in cleaned.splitlines() if ln.strip()), "")
    if not first_line:
        return DEFAULT_PROJECT_NAME

    # 取首个核心分句
    sentence = re.split(r"[。！？!?;\n]+", first_line, maxsplit=1)[0].strip()
    if not sentence:
        sentence = first_line

    if _has_cjk(sentence):
        # 过长时先尝试取逗号前主句（前提是主句够长，能表达主题）
        if len(sentence) > 22:
            parts = [p.strip() for p in re.split(r"[，,、]+", sentence) if p.strip()]
            if parts:
                acc = parts[0]
                for p in parts[1:]:
                    if len(acc) >= 10:
                        break
                    if len(acc) + len(p) <= 18:
                        acc = f"{acc}{p}"
                    else:
                        break
                sentence = acc
        stripped = _CN_FILLER_PREFIX_RE.sub("", sentence).strip()
        if len(stripped) >= 3:
            sentence = stripped
        stripped_end = _CN_FILLER_SUFFIX_RE.sub("", sentence).strip()
        if len(stripped_end) >= 3:
            sentence = stripped_end
        sentence = re.sub(r"^(?:一个|一款|一份|一套|个)\s*", "", sentence).strip() or sentence
        # 去掉客套词后仍超长，且没有可断句的标点：句中硬截会得到半截话，宁可退回默认名
        if len(sentence) > _FALLBACK_MAX_CJK_TITLE_CHARS:
            return DEFAULT_PROJECT_NAME
        title = clean_generated_title(sentence, max_cjk_chars=_FALLBACK_MAX_CJK_TITLE_CHARS)
        if mode == "slides" and title and len(title) <= 14 and not any(
            k in title for k in ("演示", "PPT", "幻灯片", "汇报", "方案", "规划", "报告")
        ):
            title = f"{title}演示"
        return title or DEFAULT_PROJECT_NAME

    stripped_en = _EN_FILLER_PREFIX_RE.sub("", sentence).strip()
    if len(stripped_en) >= 3:
        sentence = stripped_en
    stripped_en = _EN_FILLER_SUFFIX_RE.sub("", sentence).strip()
    if len(stripped_en) >= 3:
        sentence = stripped_en
    title = clean_generated_title(sentence)
    if title and title[0].islower():
        title = title[0].upper() + title[1:]
    return title or DEFAULT_PROJECT_NAME


def resolve_anthropic_messages_url(base_url: str) -> str:
    base = (base_url or "").strip().rstrip("/")
    if not base:
        return ""
    if base.endswith("/v1/messages"):
        return base
    if base.endswith("/v1"):
        return f"{base}/messages"
    return f"{base}/v1/messages"


def resolve_openai_chat_url(base_url: str) -> str:
    base = (base_url or "").strip().rstrip("/")
    if not base:
        return ""
    if base.endswith("/v1/chat/completions"):
        return base
    if base.endswith("/v1"):
        return f"{base}/chat/completions"
    return f"{base}/v1/chat/completions"


def extract_text_from_llm_payload(payload: Any) -> str:
    """兼容 Anthropic Messages 与 OpenAI Chat Completions 响应结构。"""
    if not isinstance(payload, dict):
        return ""
    # Anthropic: {"content": [{"type": "text", "text": "..."}]}
    content = payload.get("content")
    if isinstance(content, list):
        parts = [
            str(block.get("text") or "")
            for block in content
            if isinstance(block, dict) and block.get("type") == "text"
        ]
        joined = "".join(parts).strip()
        if joined:
            return joined
    elif isinstance(content, str) and content.strip():
        return content.strip()
    # OpenAI: {"choices": [{"message": {"content": "..."}}]}
    choices = payload.get("choices")
    if isinstance(choices, list) and choices:
        first = choices[0]
        if isinstance(first, dict):
            msg = first.get("message")
            if isinstance(msg, dict) and isinstance(msg.get("content"), str):
                return msg["content"].strip()
            if isinstance(first.get("text"), str):
                return first["text"].strip()
    return ""


def _http_post_json(url: str, headers: dict[str, str], payload: dict[str, Any], timeout: float) -> dict:
    data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    req = urllib.request.Request(url, data=data, headers=headers, method="POST")
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        raw = resp.read().decode("utf-8", errors="replace")
    parsed = json.loads(raw)
    return parsed if isinstance(parsed, dict) else {}


def _build_user_prompt(message: str, mode: str | None) -> str:
    trimmed = (message or "").strip()[:_MAX_INPUT_CHARS]
    hint = ""
    if mode == "slides":
        hint = "（场景：演示文稿/幻灯片）\n"
    return f"{hint}用户输入：\n{trimmed}"


def _build_shorten_prompt(title: str, length: int, limit: int, message: str, mode: str | None) -> str:
    unit = "个字" if _has_cjk(title) else "个词"
    hint = "（场景：演示文稿/幻灯片）\n" if mode == "slides" else ""
    return (
        f"{hint}当前标题（共 {length} {unit}，上限 {limit} {unit}）：{title}\n\n"
        f"用户原始需求：\n{(message or '').strip()[:_MAX_INPUT_CHARS]}"
    )


def _merge_usage(first: dict | None, second: dict | None) -> dict | None:
    if not isinstance(first, dict):
        return second if isinstance(second, dict) else None
    if not isinstance(second, dict):
        return first
    merged = dict(first)
    for key, value in second.items():
        if isinstance(value, (int, float)) and isinstance(merged.get(key), (int, float)):
            merged[key] = merged[key] + value
        else:
            merged.setdefault(key, value)
    return merged


def _request_title(
    system_prompt: str, user_content: str, *, base_url: str, token: str, model: str
) -> tuple[str | None, dict | None]:
    """请求一次模型给出的标题；失败时返回 (None, None)。"""
    anthropic_url = resolve_anthropic_messages_url(base_url)
    anthropic_headers = {
        "Content-Type": "application/json",
        "anthropic-version": "2023-06-01",
        "x-api-key": token,
        "Authorization": f"Bearer {token}",
    }
    # 依次尝试：① 关闭思考（快且省）；② 放开思考并给足额度（见 _TITLE_MAX_TOKENS_WITH_THINKING）
    common_payload = {
        "model": model,
        "temperature": 0.2,
        "system": system_prompt,
        "messages": [{"role": "user", "content": user_content}],
    }
    anthropic_payloads = [
        {**common_payload, "max_tokens": _TITLE_MAX_TOKENS, "thinking": {"type": "disabled"}},
        {**common_payload, "max_tokens": _TITLE_MAX_TOKENS_WITH_THINKING},
    ]
    openai_only = False
    for payload in anthropic_payloads:
        try:
            resp = _http_post_json(anthropic_url, anthropic_headers, payload, TITLE_TIMEOUT_SECONDS)
        except urllib.error.HTTPError as exc:
            if exc.code in (400, 422):
                continue  # 网关不接受该请求体（如不认识 thinking 参数）：换下一种
            openai_only = exc.code in (404, 405)
            break
        except Exception:  # noqa: BLE001
            break
        text = extract_text_from_llm_payload(resp)
        if text:
            usage = resp.get("usage") if isinstance(resp.get("usage"), dict) else None
            return text, usage
        # 有响应但没有正文（如思考占满了输出额度）：换下一种请求体
    if not openai_only:
        return None, None

    # 兼容只暴露 OpenAI /v1/chat/completions 的中转网关
    try:
        openai_url = resolve_openai_chat_url(base_url)
        openai_headers = {
            "Content-Type": "application/json",
            "Authorization": f"Bearer {token}",
        }
        # chat/completions 没有通用的“关闭思考”参数，推理模型的思考同样计入 max_tokens，直接给足额度
        openai_payload = {
            "model": model,
            "max_tokens": _TITLE_MAX_TOKENS_WITH_THINKING,
            "temperature": 0.2,
            "messages": [
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": user_content},
            ],
        }
        resp = _http_post_json(openai_url, openai_headers, openai_payload, TITLE_TIMEOUT_SECONDS)
        text = extract_text_from_llm_payload(resp)
        usage = resp.get("usage") if isinstance(resp.get("usage"), dict) else None
        return (text or None), usage
    except Exception:  # noqa: BLE001
        return None, None


def _call_llm_sync(
    message: str,
    mode: str | None,
    model: str | None,
    byok: dict[str, Any] | None,
) -> tuple[str | None, dict | None]:
    settings = get_settings()
    if byok:
        base_url = str(byok.get("base_url") or "").strip()
        token = str(byok.get("token") or "").strip()
        resolved_model = (model or byok.get("model") or "").strip() or (
            settings.models[0] if settings.models else "claude-haiku-4-5"
        )
        if not base_url or not token:
            return None, None
        gw = gateway.status(None, base_url, block_private=True)
        if not gw.get("reachable"):
            return None, None
    else:
        base_url = settings.anthropic_base_url.strip()
        token = settings.anthropic_auth_token.strip()
        resolved_model = (model or "").strip() or (
            settings.models[0] if settings.models else "claude-haiku-4-5"
        )
        if not base_url or not token:
            return None, None
        if db.daily_tokens(db.today()) >= settings.daily_token_budget:
            return None, None

    request = dict(base_url=base_url, token=token, model=resolved_model)
    text, usage = _request_title(TITLE_SYSTEM_PROMPT, _build_user_prompt(message, mode), **request)
    if not text:
        return None, None

    # 模型数不准字数：标题超长时把实际字数告诉它，请它再改短一次——硬截会得到半截话
    title = _normalize_generated_title(text)
    length, limit = _title_length(title), _title_limit(title)
    if length <= limit:
        return text, usage
    shorter, extra_usage = _request_title(
        _SHORTEN_TITLE_SYSTEM_PROMPT,
        _build_shorten_prompt(title, length, limit, message, mode),
        **request,
    )
    if not shorter:
        return text, usage
    return shorter, _merge_usage(usage, extra_usage)


def _emit_title_updated(buses: list[Any], project_id: str, name: str) -> None:
    seen: set[int] = set()
    all_buses = list(buses)
    state = runs.RUNS.get(project_id)
    if state is not None and state.bus is not None:
        all_buses.append(state.bus)

    frame = {
        "type": "CUSTOM",
        "name": "project.title_updated",
        "value": {"project_id": project_id, "name": name},
        "timestamp": int(time.time() * 1000),
    }
    for bus in all_buses:
        if bus is None or id(bus) in seen:
            continue
        seen.add(id(bus))
        if hasattr(bus, "finished") and bus.finished.is_set():
            continue
        try:
            bus.publish(dict(frame))
        except Exception:  # noqa: BLE001
            pass


def _read_project_auto_state(project_id: str) -> tuple[bool, str] | None:
    conn = db.get_conn()
    try:
        row = conn.execute(
            "SELECT name, auto_title FROM projects WHERE id = ?", (project_id,)
        ).fetchone()
    finally:
        conn.close()
    if row is None:
        return None
    return bool(row["auto_title"]), str(row["name"] or "")


def _persist_auto_title(project_id: str, title: str) -> tuple[bool, str] | None:
    """仅当项目仍处于 auto_title=1 时写入 AI 标题；返回 (是否写入, 当前最终名称)。"""
    conn = db.get_conn()
    try:
        cur = conn.execute(
            "UPDATE projects SET name = ?, auto_title = 0, updated_at = ?"
            " WHERE id = ? AND auto_title = 1",
            (title[:80], db.now_iso(), project_id),
        )
        conn.commit()
        row = conn.execute("SELECT name FROM projects WHERE id = ?", (project_id,)).fetchone()
    finally:
        conn.close()
    if row is None:
        return None
    return cur.rowcount > 0, str(row["name"])


async def _run_auto_title(
    project_id: str,
    message: str,
    mode: str | None,
    model: str | None,
    byok_dict: dict[str, Any] | None,
    entry: _InflightTitle,
) -> str | None:
    try:
        state = _read_project_auto_state(project_id)
        if state is None:
            return None
        is_auto, current_name = state
        if not is_auto:
            return current_name

        llm_fn = CALL_LLM_FN or _call_llm_sync
        raw_title: str | None = None
        usage: dict | None = None
        try:
            raw_title, usage = await asyncio.wait_for(
                asyncio.to_thread(llm_fn, message, mode, model, byok_dict),
                timeout=TITLE_TIMEOUT_SECONDS + 2.0,
            )
        except Exception as exc:  # noqa: BLE001
            sys.stderr.write(f"[title_gen] AI 标题生成降级: {type(exc).__name__}\n")

        if usage and not byok_dict:
            try:
                tokens = db.tokens_of(usage)
                if tokens > 0:
                    db.add_daily_tokens(db.today(), tokens)
            except Exception:  # noqa: BLE001
                pass

        ai_title = clean_generated_title(raw_title)
        if not ai_title:
            sys.stderr.write("[title_gen] AI 标题不可用，改用本地兜底标题\n")
        title = ai_title or fallback_summarize_title(message, mode=mode)
        result = _persist_auto_title(project_id, title)
        if result is None:
            return None
        updated, final_name = result
        if updated:
            _emit_title_updated(entry.buses, project_id, final_name)
        return final_name
    finally:
        if _INFLIGHT.get(project_id) is entry:
            _INFLIGHT.pop(project_id, None)


def schedule_auto_title(
    project_id: str,
    *,
    message: str,
    mode: str | None = None,
    model: str | None = None,
    byok: ByokConfig | dict[str, Any] | None = None,
    bus: Any = None,
) -> asyncio.Task[str | None] | None:
    """异步启动（或复用）项目标题总结任务；不阻塞调用方。"""
    existing = _INFLIGHT.get(project_id)
    if existing is not None and not existing.task.done():
        if bus is not None and bus not in existing.buses:
            existing.buses.append(bus)
        return existing.task

    state = _read_project_auto_state(project_id)
    if state is None or not state[0]:
        return None

    byok_dict = byok.model_dump() if isinstance(byok, ByokConfig) else (dict(byok) if isinstance(byok, dict) else None)
    entry = _InflightTitle(task=None, buses=[bus] if bus is not None else [])  # type: ignore[arg-type]
    task = asyncio.create_task(
        _run_auto_title(project_id, message, mode, model, byok_dict, entry)
    )
    entry.task = task
    _INFLIGHT[project_id] = entry
    return task


async def summarize_and_update_project(
    project_id: str,
    *,
    message: str,
    mode: str | None = None,
    model: str | None = None,
    byok: ByokConfig | dict[str, Any] | None = None,
    bus: Any = None,
) -> str | None:
    """供 POST /api/projects/{pid}/title 调用：等待或复用本项目的标题摘要任务。"""
    task = schedule_auto_title(
        project_id,
        message=message,
        mode=mode,
        model=model,
        byok=byok,
        bus=bus,
    )
    if task is not None:
        return await task
    state = _read_project_auto_state(project_id)
    return state[1] if state is not None else None
