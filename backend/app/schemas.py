"""请求/响应模型。"""

from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, field_validator

Mode = Literal["engineer", "team", "slides"]


class WorkspaceCreate(BaseModel):
    name: str

    @field_validator("name")
    @classmethod
    def _non_empty_workspace_name(cls, value: str) -> str:
        value = (value or "").strip()
        if not value:
            raise ValueError("工作区名称不能为空")
        return value[:40]


class WorkspaceUpdate(BaseModel):
    name: str

    @field_validator("name")
    @classmethod
    def _non_empty_workspace_name(cls, value: str) -> str:
        value = (value or "").strip()
        if not value:
            raise ValueError("工作区名称不能为空")
        return value[:40]


class ProjectCreate(BaseModel):
    name: str | None = None
    mode: Mode = "engineer"
    model: str | None = None
    workspace_id: str | None = None
    auto_title: bool = False


class ProjectUpdate(BaseModel):
    name: str

    @field_validator("name")
    @classmethod
    def _non_empty_name(cls, value: str) -> str:
        value = (value or "").strip()
        if not value:
            raise ValueError("项目名称不能为空")
        return value[:80]


class ProjectFavoriteUpdate(BaseModel):
    favorited: bool


class FileWrite(BaseModel):
    path: str
    content: str


class FileRename(BaseModel):
    old_path: str
    new_path: str


class GatewayProbeRequest(BaseModel):
    base_url: str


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


class ProjectTitleRequest(BaseModel):
    message: str
    mode: Mode = "engineer"
    model: str | None = None
    byok: ByokConfig | None = None


class PreviewStorageUpdate(BaseModel):
    data: dict[str, str]
    updated_at: int | float | None = None


class SandboxStartRequest(BaseModel):
    command: str | None = None
    force_restart: bool = False


class SandboxExecRequest(BaseModel):
    command: str
    timeout_sec: int | None = None
    source: Literal["terminal", "agent"] = "terminal"

    @field_validator("command")
    @classmethod
    def _non_empty_command(cls, value: str) -> str:
        value = (value or "").strip()
        if not value:
            raise ValueError("执行命令不能为空")
        return value

