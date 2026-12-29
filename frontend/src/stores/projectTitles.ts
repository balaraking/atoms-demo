import { defineStore } from "pinia";

import { summarizeProjectTitle } from "../api";
import type { ByokConfig } from "../byok";
import type { Mode } from "../types";

export interface AutoTitlePayload {
  message: string;
  mode: Mode;
  model?: string | null;
  byok?: ByokConfig;
}

const inflight = new Map<string, Promise<string | null>>();

/**
 * 跨页面共享的项目标题异步同步状态（首页、侧边栏、普通工作台、幻灯片工作台）：
 * - 用户提交问题后立即异步请求后端 AI 总结标题，不阻塞页面跳转与主构建流
 * - 摘要返回（或 SSE 收到 project.title_updated）后统一广播到所有视图
 */
export const useProjectTitlesStore = defineStore("projectTitles", {
  state: () => ({
    generating: {} as Record<string, boolean>,
    resolved: {} as Record<string, string>,
    version: 0,
  }),
  actions: {
    isGenerating(pid: string): boolean {
      return Boolean(pid && this.generating[pid]);
    },
    titleOf(pid: string): string | undefined {
      return pid ? this.resolved[pid] : undefined;
    },
    applyTitleUpdate(pid: string, name: string) {
      const cleaned = (name || "").trim();
      if (!pid || !cleaned) return;
      if (this.generating[pid]) {
        const nextGen = { ...this.generating };
        delete nextGen[pid];
        this.generating = nextGen;
      }
      if (this.resolved[pid] !== cleaned) {
        this.resolved = { ...this.resolved, [pid]: cleaned };
        this.version += 1;
      }
    },
    startAutoTitle(pid: string, payload: AutoTitlePayload): Promise<string | null> {
      if (!pid || !payload.message.trim()) return Promise.resolve(null);
      const existing = inflight.get(pid);
      if (existing) return existing;

      this.generating = { ...this.generating, [pid]: true };
      const task = summarizeProjectTitle(pid, payload)
        .then((updated) => {
          const nextName = (updated?.name || "").trim();
          if (nextName) {
            this.applyTitleUpdate(pid, nextName);
            return nextName;
          }
          return null;
        })
        .catch(() => null)
        .finally(() => {
          inflight.delete(pid);
          if (this.generating[pid]) {
            const nextGen = { ...this.generating };
            delete nextGen[pid];
            this.generating = nextGen;
          }
        });

      inflight.set(pid, task);
      return task;
    },
    reset() {
      inflight.clear();
      this.generating = {};
      this.resolved = {};
      this.version = 0;
    },
  },
});
