import type { ByokConfig } from "./byok";
import { clearLocalPreviewStorage, type PreviewStorageSnapshot } from "./previewStorage";
import type {
  EnvGatewayConfig,
  GatewayStatus,
  Mode,
  Project,
  ProjectDetail,
  SandboxExecResult,
  SandboxLogEntry,
  SandboxStatus,
  VersionDetail,
  Workspace,
} from "./types";

export class ApiError extends Error {
  status: number;
  constructor(status: number, text: string) {
    super(text);
    this.status = status;
  }
}

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    headers: { "Content-Type": "application/json" },
    ...init,
  });
  if (!res.ok) {
    throw new ApiError(res.status, await res.text().catch(() => res.statusText));
  }
  const ct = res.headers.get("content-type") || "";
  if (ct.includes("application/json")) {
    return (await res.json()) as T;
  }
  return undefined as unknown as T;
}

export interface BudgetInfo {
  used: number;
  limit: number;
  exhausted: boolean;
}

export interface HealthInfo {
  ok: boolean;
  version: string;
  gateway: GatewayStatus;
  env_config?: EnvGatewayConfig;
  budget: BudgetInfo;
}

export const getHealth = () => api<HealthInfo>("/api/health");

export const probeGateway = (baseUrl: string) =>
  api<GatewayStatus>("/api/gateway/probe", {
    method: "POST",
    body: JSON.stringify({ base_url: baseUrl }),
  });

export const listWorkspaces = () => api<Workspace[]>("/api/workspaces");

export const createWorkspace = (name: string) =>
  api<Workspace>("/api/workspaces", {
    method: "POST",
    body: JSON.stringify({ name }),
  });

export const renameWorkspace = (wid: string, name: string) =>
  api<Workspace>(`/api/workspaces/${encodeURIComponent(wid)}`, {
    method: "PATCH",
    body: JSON.stringify({ name }),
  });

export const deleteWorkspace = (wid: string) =>
  api<{ ok: boolean; id: string; deleted_projects: number }>(
    `/api/workspaces/${encodeURIComponent(wid)}`,
    { method: "DELETE" },
  );

export const listProjects = (workspaceId?: string) =>
  api<Project[]>(
    workspaceId ? `/api/projects?workspace_id=${encodeURIComponent(workspaceId)}` : "/api/projects",
  );

export const createProject = (body: {
  name?: string;
  mode: string;
  model?: string | null;
  workspace_id?: string | null;
  auto_title?: boolean;
}) => api<Project>("/api/projects", { method: "POST", body: JSON.stringify(body) });

/** 克隆预置作品：新项目的工作区里直接是预置源码（v1 版本），不经过 agent。 */
export const clonePreset = (
  presetId: string,
  model: string | null = null,
  workspaceId: string | null = null,
) =>
  api<Project>(`/api/presets/${encodeURIComponent(presetId)}/clone`, {
    method: "POST",
    body: JSON.stringify({ model, workspace_id: workspaceId }),
  });

export const getProject = (pid: string) => api<ProjectDetail>(`/api/projects/${pid}`);

export const renameProject = (pid: string, name: string) =>
  api<Project>(`/api/projects/${pid}`, {
    method: "PATCH",
    body: JSON.stringify({ name }),
  });

export const summarizeProjectTitle = (
  pid: string,
  body: {
    message: string;
    mode: Mode;
    model?: string | null;
    byok?: ByokConfig;
  },
) =>
  api<Project>(`/api/projects/${encodeURIComponent(pid)}/title`, {
    method: "POST",
    body: JSON.stringify(body),
  });

export const deleteProject = async (pid: string) => {
  const res = await api<{ ok: boolean; id: string }>(`/api/projects/${pid}`, {
    method: "DELETE",
  });
  clearLocalPreviewStorage(pid);
  return res;
};

export const getPreviewStorage = (pid: string) =>
  api<PreviewStorageSnapshot>(`/api/projects/${encodeURIComponent(pid)}/preview-storage`);

export const savePreviewStorage = (
  pid: string,
  payload: PreviewStorageSnapshot,
  init?: RequestInit,
) =>
  api<{ ok: boolean; updated_at: number; count: number }>(
    `/api/projects/${encodeURIComponent(pid)}/preview-storage`,
    {
      method: "PUT",
      body: JSON.stringify(payload),
      ...init,
    },
  );

export const setProjectFavorite = (pid: string, favorited: boolean) =>
  api<Project>(`/api/projects/${pid}/favorite`, {
    method: "PATCH",
    body: JSON.stringify({ favorited }),
  });

/** 轮询专用：只取运行状态，不下载历史消息与事件 */
export const getRunStatus = (pid: string) =>
  api<{ active: boolean; turn_id: string | null }>(`/api/projects/${pid}/run`);

export const listModels = () => api<{ models: string[] }>("/api/models");

export const stopProject = (pid: string) =>
  api<{ ok: boolean }>(`/api/projects/${pid}/stop`, { method: "POST" });

export const getVersionDetail = (pid: string, seq: number) =>
  api<VersionDetail>(`/api/projects/${pid}/versions/${seq}`);

export const readVersionFile = (pid: string, seq: number, path: string) =>
  api<{ seq: number; path: string; content: string }>(
    `/api/projects/${pid}/versions/${seq}?path=${encodeURIComponent(path)}`,
  );

export const restoreVersion = (pid: string, seq: number) =>
  api<{ seq: number; source: string; summary: string }>(
    `/api/projects/${pid}/versions/${seq}/restore`,
    { method: "POST" },
  );

export const listProjectFiles = (pid: string) =>
  api<{ files: string[] }>(`/api/projects/${pid}/files`);

export const readProjectFile = (pid: string, path: string) =>
  api<{ path: string; content: string }>(
    `/api/projects/${pid}/files?path=${encodeURIComponent(path)}`,
  );

export const writeProjectFile = (pid: string, path: string, content: string) =>
  api<{ ok: boolean; path: string; seq: number }>(`/api/projects/${pid}/files`, {
    method: "PUT",
    body: JSON.stringify({ path, content }),
  });

export const renameProjectFile = (pid: string, oldPath: string, newPath: string) =>
  api<{ ok: boolean; old_path: string; new_path: string; seq: number }>(
    `/api/projects/${pid}/files/rename`,
    {
      method: "POST",
      body: JSON.stringify({ old_path: oldPath, new_path: newPath }),
    },
  );

export const deleteProjectFile = (pid: string, path: string) =>
  api<{ ok: boolean; path: string; seq: number }>(
    `/api/projects/${pid}/files?path=${encodeURIComponent(path)}`,
    { method: "DELETE" },
  );

export const getSandboxStatus = (pid: string) =>
  api<SandboxStatus>(`/api/projects/${encodeURIComponent(pid)}/sandbox`);

export const startSandbox = (
  pid: string,
  body?: { command?: string; force_restart?: boolean },
) =>
  api<SandboxStatus>(`/api/projects/${encodeURIComponent(pid)}/sandbox/start`, {
    method: "POST",
    body: JSON.stringify(body || {}),
  });

export const restartSandbox = (pid: string, body?: { command?: string }) =>
  api<SandboxStatus>(`/api/projects/${encodeURIComponent(pid)}/sandbox/restart`, {
    method: "POST",
    body: JSON.stringify(body || {}),
  });

export const stopSandbox = (pid: string) =>
  api<SandboxStatus>(`/api/projects/${encodeURIComponent(pid)}/sandbox/stop`, {
    method: "POST",
  });

export const keepAliveSandbox = (pid: string) =>
  api<{ ok: boolean }>(`/api/projects/${encodeURIComponent(pid)}/sandbox/keepalive`, {
    method: "POST",
  });

export const execSandboxCommand = (
  pid: string,
  body: { command: string; timeout_sec?: number; source?: "terminal" | "agent" },
) =>
  api<SandboxExecResult>(`/api/projects/${encodeURIComponent(pid)}/sandbox/exec`, {
    method: "POST",
    body: JSON.stringify(body),
  });

export const getSandboxLogs = (pid: string) =>
  api<{ logs: SandboxLogEntry[] }>(`/api/projects/${encodeURIComponent(pid)}/sandbox/logs`);

export const clearSandboxLogs = (pid: string) =>
  api<{ ok: boolean }>(`/api/projects/${encodeURIComponent(pid)}/sandbox/logs`, {
    method: "DELETE",
  });

