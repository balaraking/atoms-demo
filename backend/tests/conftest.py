"""全局测试保险：任何测试都不得真的调起 SDK。

没有显式注入假 query 的测试若走到 runner._query_fn()，立刻以 AssertionError
失败——而不是花真实额度跑一个 agent（曾发生过一次，见台账 Task 12 事故）。
需要假 query 的测试在自己的夹具里 monkeypatch.setattr(runner, "QUERY_FN", fake)
（非 autouse 夹具在 autouse 之后生效，会覆盖这里的哨兵）。
"""

from __future__ import annotations

import pytest

from app import title_gen
from app.agent import runner


@pytest.fixture(autouse=True)
def _no_real_sdk_queries(monkeypatch):
    async def tripwire(*args, **kwargs):
        raise AssertionError("测试里不得真的调用 query()：请在夹具中注入假 query（runner.QUERY_FN）")
        yield  # pragma: no cover — 让它成为异步生成器

    monkeypatch.setattr(runner, "QUERY_FN", tripwire)
    monkeypatch.setattr(title_gen, "CALL_LLM_FN", lambda *args, **kwargs: (None, None))
    yield
