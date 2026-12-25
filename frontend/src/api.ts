import type { GatewayStatus, Project, ProjectDetail } from "./types";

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
  budget: BudgetInfo;
}

export const getHealth = () => api<HealthInfo>("/api/health");

export const listProjects = () => api<Project[]>("/api/projects");

export const createProject = (body: {
  name?: string;
  mode: string;
  model?: string | null;
}) => api<Project>("/api/projects", { method: "POST", body: JSON.stringify(body) });

/** 克隆预置作品：新项目的工作区里直接是预置源码（v1 版本），不经过 agent。 */
export const clonePreset = (presetId: string, model: string | null = null) =>
  api<Project>(`/api/presets/${encodeURIComponent(presetId)}/clone`, {
    method: "POST",
    body: JSON.stringify({ model }),
  });

export const getProject = (pid: string) => api<ProjectDetail>(`/api/projects/${pid}`);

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
