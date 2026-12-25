import { defineStore } from "pinia";

import {
  ApiError,
  createWorkspace,
  deleteWorkspace,
  listWorkspaces,
  renameWorkspace,
} from "../api";
import type { Workspace } from "../types";

const ACTIVE_WORKSPACE_KEY = "atoms:active-workspace";
export const DEFAULT_WORKSPACE_ID = "default";

const FALLBACK_DEFAULT_WORKSPACE: Workspace = {
  id: DEFAULT_WORKSPACE_ID,
  name: "Atoms 本地工作区",
  is_default: true,
  project_count: 0,
  created_at: "",
  updated_at: "",
};

function readStoredActiveId(): string {
  try {
    return localStorage.getItem(ACTIVE_WORKSPACE_KEY)?.trim() || DEFAULT_WORKSPACE_ID;
  } catch {
    return DEFAULT_WORKSPACE_ID;
  }
}

function writeStoredActiveId(id: string): void {
  try {
    localStorage.setItem(ACTIVE_WORKSPACE_KEY, id);
  } catch {
    /* ignore */
  }
}

export const useWorkspaceStore = defineStore("workspace", {
  state: () => ({
    workspaces: [] as Workspace[],
    activeId: readStoredActiveId(),
    loading: false,
    loaded: false,
    error: "",
    createModalOpen: false,
  }),
  getters: {
    list: (state): Workspace[] =>
      state.workspaces.length > 0 ? state.workspaces : [FALLBACK_DEFAULT_WORKSPACE],
    activeWorkspace(state): Workspace {
      const found = state.workspaces.find((w) => w.id === state.activeId);
      if (found) return found;
      if (state.workspaces.length > 0) return state.workspaces[0];
      return FALLBACK_DEFAULT_WORKSPACE;
    },
    activeName(): string {
      return this.activeWorkspace.name;
    },
  },
  actions: {
    async load() {
      this.loading = true;
      this.error = "";
      try {
        const items = await listWorkspaces();
        this.workspaces = items;
        if (items.length > 0 && !items.some((w) => w.id === this.activeId)) {
          this.activeId = items[0].id;
          writeStoredActiveId(this.activeId);
        }
      } catch (e) {
        this.error =
          e instanceof ApiError ? `加载工作区失败（${e.status}）` : "无法连接服务端";
      } finally {
        this.loading = false;
        this.loaded = true;
      }
    },
    select(id: string) {
      this.activeId = id || DEFAULT_WORKSPACE_ID;
      writeStoredActiveId(this.activeId);
    },
    async create(name: string): Promise<Workspace> {
      const ws = await createWorkspace(name.trim());
      this.workspaces = [...this.workspaces, ws];
      this.select(ws.id);
      return ws;
    },
    async rename(id: string, name: string): Promise<Workspace> {
      const updated = await renameWorkspace(id, name.trim());
      this.workspaces = this.workspaces.map((w) => (w.id === id ? updated : w));
      return updated;
    },
    async remove(id: string): Promise<void> {
      await deleteWorkspace(id);
      this.workspaces = this.workspaces.filter((w) => w.id !== id);
      if (this.activeId === id) {
        const nextId = this.workspaces[0]?.id ?? DEFAULT_WORKSPACE_ID;
        this.select(nextId);
      }
    },
    openCreateModal() {
      this.createModalOpen = true;
    },
    closeCreateModal() {
      this.createModalOpen = false;
    },
  },
});
