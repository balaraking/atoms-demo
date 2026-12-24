"""请求/响应模型。"""

from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel

Mode = Literal["engineer", "team"]


class ProjectCreate(BaseModel):
    name: str | None = None
    mode: Mode = "engineer"
    model: str | None = None


class FileWrite(BaseModel):
    path: str
    content: str


class ByokConfig(BaseModel):
    base_url: str
    token: str
    model: str | None = None


class ChatRequest(BaseModel):
    message: str
    mode: Mode = "engineer"
    model: str | None = None
    bugfix: bool = False
    error_context: dict[str, Any] | None = None
    byok: ByokConfig | None = None
