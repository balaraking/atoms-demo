import { onBeforeUnmount, onMounted, ref, type Ref } from "vue";

import { getProject, getRunStatus, listModels, listProjectFiles, stopProject } from "../api";
import { readByok } from "../byok";
import { parseSSEStream } from "../sse";
import { didTurnStart, mergeWorkspaceFiles, useAguiStore } from "../stores/agui";
import { useByokStore } from "../stores/byok";
import { usePendingStore } from "../stores/pending";
import type { AguiFrame, Mode, ProjectDetail } from "../types";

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
const FILES_SYNC_DEBOUNCE_MS = 250;
const REATTACH_RETRY_MS = 1200;
const MAX_REATTACH_RETRIES = 2;

/**
 * 一个项目的运行逻辑，普通工作台与幻灯片工作台共用：
 * - 加载项目详情并回放历史
 * - 若退出重进时任务仍在运行，立即通过 GET /run/stream 重放已缓冲事件并实时续接流
 * - 运行期间按文件变更事件即时更新工作区文件列表，无需等整轮完成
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
  let filesSyncTimer: ReturnType<typeof setTimeout> | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let streamController: AbortController | null = null;
  let unmounted = false;
  let userSeq = 0;

  function abortStream() {
    if (streamController) {
      streamController.abort();
      streamController = null;
    }
  }

  function stopPolling() {
    if (pollTimer) {
      clearTimeout(pollTimer);
      pollTimer = null;
    }
    if (retryTimer) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
  }

  function clearFilesSyncTimer() {
    if (filesSyncTimer) {
      clearTimeout(filesSyncTimer);
      filesSyncTimer = null;
    }
  }

  async function refreshWorkspaceFiles() {
    if (unmounted || !detail.value) return;
    try {
      const res = await listProjectFiles(pid);
      if (unmounted || !detail.value) return;
      if (Array.isArray(res.files)) {
        detail.value = { ...detail.value, files: mergeWorkspaceFiles([], [], res.files) };
      }
    } catch {
      /* 运行期间偶发失败忽略，后续事件或收尾会再同步 */
    }
  }

  function scheduleFilesSync() {
    clearFilesSyncTimer();
    filesSyncTimer = setTimeout(() => {
      filesSyncTimer = null;
      void refreshWorkspaceFiles();
    }, FILES_SYNC_DEBOUNCE_MS);
  }

  function applyLiveFilesFromFrame(frame: AguiFrame) {
    if (!detail.value || !frame || typeof frame !== "object") return;
    if (frame.type === "CUSTOM" && frame.name === "files.changed") {
      const changed: string[] = Array.isArray(frame.value?.changed) ? frame.value.changed : [];
      const snapshot: string[] | null = Array.isArray(frame.value?.files)
        ? frame.value.files
        : null;
      const nextFiles = mergeWorkspaceFiles(detail.value.files, changed, snapshot);
      detail.value = { ...detail.value, files: nextFiles };
      if (snapshot === null) {
        scheduleFilesSync();
      }
      return;
    }
    if (frame.type === "TOOL_CALL_RESULT" && !frame.isError) {
      // 兼容仅发 TOOL_CALL_RESULT 未带 files 快照的场景，兜底拉一次真实文件树
      const tool = [...agui.terminalEvents]
        .reverse()
        .find((e) => e.kind === "tool" && e.toolCallId === frame.toolCallId);
      if (
        tool &&
        (tool.toolName === "Write" ||
          tool.toolName === "Edit" ||
          tool.toolName === "MultiEdit" ||
          tool.toolName === "Bash")
      ) {
        scheduleFilesSync();
      }
    }
  }

  async function loadDetailInternal(reattachRetry: number) {
    abortStream();
    stopPolling();
    clearFilesSyncTimer();
    const d = await getProject(pid);
    if (unmounted) return;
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
      void attachActiveRun(reattachRetry);
    }
  }

  async function loadDetail() {
    await loadDetailInternal(0);
  }

  async function attachActiveRun(retryCount: number) {
    if (unmounted) return;
    abortStream();
    stopPolling();
    const controller = new AbortController();
    streamController = controller;
    let sawTerminal = false;
    try {
      const res = await fetch(`/api/projects/${pid}/run/stream`, {
        signal: controller.signal,
      });
      if (unmounted) return;
      if (res.status === 204) {
        await loadDetail();
        return;
      }
      if (!res.ok) {
        startPolling();
        return;
      }
      for await (const frame of parseSSEStream(res)) {
        if (unmounted) return;
        agui.dispatch(frame);
        applyLiveFilesFromFrame(frame);
        if (frame.type === "RUN_FINISHED" || frame.type === "RUN_ERROR") {
          sawTerminal = true;
        }
      }
    } catch {
      if (unmounted || controller.signal.aborted) return;
    } finally {
      if (streamController === controller) {
        streamController = null;
      }
    }

    if (unmounted) return;
    if (sawTerminal) {
      await loadDetail();
      return;
    }
    // 非预期断流：先查运行态，未结束则短暂退避重连，避免退回空白等待
    try {
      const status = await getRunStatus(pid);
      if (unmounted) return;
      if (!status.active) {
        await loadDetail();
        return;
      }
    } catch {
      /* 继续走降级逻辑 */
    }
    if (retryCount < MAX_REATTACH_RETRIES) {
      retryTimer = setTimeout(() => {
        retryTimer = null;
        void loadDetailInternal(retryCount + 1);
      }, REATTACH_RETRY_MS);
    } else {
      startPolling();
    }
  }

  function startPolling() {
    stopPolling();
    pollTimer = setTimeout(async () => {
      if (unmounted) return;
      try {
        const status = await getRunStatus(pid);
        if (unmounted) return;
        if (!status.active) {
          await loadDetail();
          return;
        }
        await refreshWorkspaceFiles();
      } catch {
        /* 网络抖动继续轮询 */
      }
      if (!unmounted) startPolling();
    }, POLL_MS);
  }

  async function sendChat(payload: ChatPayload) {
    abortStream();
    stopPolling();
    clearFilesSyncTimer();
    const body: ChatPayload = options.fixedMode ? { ...payload, mode: options.fixedMode } : payload;
    userEntries.value.push({
      key: --userSeq,
      text: body.message,
      turn: agui.turnCount + 1,
    });
    const frames: Record<string, any>[] = [];
    const controller = new AbortController();
    streamController = controller;
    try {
      const res = await fetch(`/api/projects/${pid}/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      if (unmounted) return;
      if (!res.ok) {
        agui.dispatch({
          type: "RUN_ERROR",
          message: res.status === 409 ? "该项目已有进行中的任务" : `请求失败（${res.status}）`,
        });
        return;
      }
      for await (const frame of parseSSEStream(res)) {
        if (unmounted) return;
        frames.push(frame);
        agui.dispatch(frame);
        applyLiveFilesFromFrame(frame);
      }
    } catch {
      if (unmounted || controller.signal.aborted) return;
      agui.dispatch({ type: "RUN_ERROR", message: "连接中断" });
      return;
    } finally {
      if (streamController === controller) {
        streamController = null;
      }
      if (!unmounted && didTurnStart(frames)) {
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
    if (first && !unmounted) {
      await sendChat({
        message: first,
        mode: mode.value,
        model: model.value || null,
        byok: readByok(),
      });
    }
  });

  onBeforeUnmount(() => {
    unmounted = true;
    abortStream();
    stopPolling();
    clearFilesSyncTimer();
  });

  return { detail, userEntries, mode, model, models, loadError, loadDetail, sendChat, stop };
}
