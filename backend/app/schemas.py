"""请求/响应模型。"""

from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, field_validator

Mode = Literal["engineer", "team", "slides"]


class ProjectCreate(BaseModel):
    name: str | None = None
    mode: Mode = "engineer"
    model: str | None = None


class ProjectFavoriteUpdate(BaseModel):
    favorited: bool


class FileWrite(BaseModel):
    path: str
    content: str


class ByokConfig(BaseModel):
    base_url: str
    token: str
    model: str | None = None

    @field_validator("base_url", "token")
    @classmethod
    def _non_empty(cls, value: str) -> str:
        value = (value or "").strip()
        if not value:
            raise ValueError("BYOK 的 base_url 与 token 不能为空")
        return value


class ChatRequest(BaseModel):
    message: str
    mode: Mode = "engineer"
    model: str | None = None
    bugfix: bool = False
    error_context: dict[str, Any] | None = None
    byok: ByokConfig | None = None
