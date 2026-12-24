import { onBeforeUnmount, onMounted, ref, type Ref } from "vue";

import { getProject, getRunStatus, listModels, stopProject } from "../api";
import { readByok } from "../byok";
import { parseSSEStream } from "../sse";
import { didTurnStart, useAguiStore } from "../stores/agui";
import { useByokStore } from "../stores/byok";
import { usePendingStore } from "../stores/pending";
import type { Mode, ProjectDetail } from "../types";

export interface ChatPayload {
  message: string;
  mode: Mode;
  model: string | null;
  byok?: any;
  bugfix?: boolean;
  error_context?: any;
}

export interface UserEntry {
  key: number;
  text: string;
  turn: number;
}

export interface UseProjectRunOptions {
  /** 固定模式（如幻灯片工作台）：加载与发送时一律使用它，忽略项目里记录的模式 */
  fixedMode?: Mode;
}

const POLL_MS = 3000;

/**
 * 一个项目的运行逻辑，普通工作台与幻灯片工作台共用：
 * 加载项目详情并回放历史、轮询运行状态、发送一轮对话（SSE 帧进 agui store）。
 * 挂载时自动完成首次加载，并发出新建项目带来的首条待发消息。
 */
export function useProjectRun(pid: string, options: UseProjectRunOptions = {}): {
  detail: Ref<ProjectDetail | null>;
  userEntries: Ref<UserEntry[]>;
  mode: Ref<Mode>;
  model: Ref<string>;
  models: Ref<string[]>;
  loadError: Ref<string>;
  loadDetail: () => Promise<void>;
  sendChat: (payload: ChatPayload) => Promise<void>;
  stop: () => Promise<void>;
} {
  const agui = useAguiStore();
  const pending = usePendingStore();
  const byok = useByokStore();

  const detail = ref<ProjectDetail | null>(null);
  const userEntries = ref<UserEntry[]>([]);
  const mode = ref<Mode>("engineer");
  const model = ref("");
  const models = ref<string[]>([]);
  const loadError = ref("");

  let pollTimer: ReturnType<typeof setTimeout> | null = null;
  let userSeq = 0;

  async function loadDetail() {
    const d = await getProject(pid);
    detail.value = d;
    loadError.value = "";
    mode.value = options.fixedMode ?? ((d.project.mode as Mode) || "engineer");
    model.value = d.project.model || "";
    agui.reset();
    userEntries.value = d.messages
      .filter((m) => m.role === "user")
      .map((m, i) => ({ key: m.id, text: m.content, turn: i + 1 }));
    for (const m of d.messages) {
      if (m.role === "assistant") {
        agui.replayEvents(m.events_json);
      }
    }
    if (d.run.active) {
      agui.runActive = true;
      startPolling();
    }
  }

  function startPolling() {
    stopPolling();
    pollTimer = setTimeout(async () => {
      try {
        const status = await getRunStatus(pid);
        if (!status.active) {
          await loadDetail();
          return;
        }
      } catch {
        /* 网络抖动继续轮询 */
      }
      startPolling();
    }, POLL_MS);
  }

  function stopPolling() {
    if (pollTimer) {
      clearTimeout(pollTimer);
      pollTimer = null;
    }
  }

  async function sendChat(payload: ChatPayload) {
    const body: ChatPayload = options.fixedMode ? { ...payload, mode: options.fixedMode } : payload;
    userEntries.value.push({
      key: --userSeq,
      text: body.message,
      turn: agui.turnCount + 1,
    });
    const frames: Record<string, any>[] = [];
    try {
      const res = await fetch(`/api/projects/${pid}/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        agui.dispatch({
          type: "RUN_ERROR",
          message: res.status === 409 ? "该项目已有进行中的任务" : `请求失败（${res.status}）`,
        });
        return;
      }
      for await (const frame of parseSSEStream(res)) {
        frames.push(frame);
        agui.dispatch(frame);
      }
    } catch {
      agui.dispatch({ type: "RUN_ERROR", message: "连接中断" });
      return;
    } finally {
      if (didTurnStart(frames)) {
        await loadDetail();
      }
    }
  }

  async function stop() {
    try {
      await stopProject(pid);
    } catch {
      /* 404 = 已结束 */
    }
  }

  onMounted(async () => {
    byok.refresh();
    try {
      models.value = (await listModels()).models;
    } catch {
      models.value = [];
    }
    try {
      await loadDetail();
    } catch {
      loadError.value = "后端暂未连接";
      return;
    }
    const first = pending.take(pid);
    if (first) {
      await sendChat({
        message: first,
        mode: mode.value,
        model: model.value || null,
        byok: readByok(),
      });
    }
  });

  onBeforeUnmount(stopPolling);

  return { detail, userEntries, mode, model, models, loadError, loadDetail, sendChat, stop };
}
