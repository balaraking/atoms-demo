import { defineStore } from "pinia";

/**
 * 首条消息待发：新建项目后由首页写入（内存 + sessionStorage 双保险，
 * 防误刷新丢失），工作台发出第一条 chat 成功后清除。
 * API 层绝不存首条消息（避免库里挂一条待发消息、刷新误触发二次发送）。
 */
const KEY_PREFIX = "atoms:pending-first-message:";

export const usePendingStore = defineStore("pending", {
  state: () => ({
    firstMessage: "" as string,
    pendingProjectId: "" as string,
  }),
  actions: {
    set(pid: string, message: string) {
      this.firstMessage = message;
      this.pendingProjectId = pid;
      try {
        sessionStorage.setItem(KEY_PREFIX + pid, message);
      } catch {
        /* 隐私模式等场景降级为仅内存 */
      }
    },
    take(pid: string): string {
      let message = "";
      if (this.pendingProjectId === pid && this.firstMessage) {
        message = this.firstMessage;
      } else {
        try {
          message = sessionStorage.getItem(KEY_PREFIX + pid) || "";
        } catch {
          message = "";
        }
      }
      this.clear(pid);
      return message;
    },
    clear(pid: string) {
      this.firstMessage = "";
      this.pendingProjectId = "";
      try {
        sessionStorage.removeItem(KEY_PREFIX + pid);
      } catch {
        /* ignore */
      }
    },
  },
});
