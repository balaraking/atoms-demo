import { computed, onBeforeUnmount, onMounted, ref, toValue, watch, type ComputedRef, type MaybeRefOrGetter, type Ref } from "vue";

import { getProject, getRunStatus, listModels, listProjectFiles, stopProject } from "../api";
import { readByok, type ByokConfig } from "../byok";
import { parseSSEStream } from "../sse";
import { didTurnStart, mergeWorkspaceFiles, useAguiStore } from "../stores/agui";
import { useByokStore } from "../stores/byok";
import { usePendingStore } from "../stores/pending";
import { useProjectTitlesStore } from "../stores/projectTitles";
import type { AguiFrame, Mode, PreviewErrorContext, ProjectDetail } from "../types";

export interface ChatPayload {
  message: string;
  mode: Mode;
  model: string | null;
  byok?: ByokConfig;
  bugfix?: boolean;
  error_context?: PreviewErrorContext;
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
 * - 支持传入 Ref / getter，在同路由组件复用切换项目时自动中断旧流并重载新项目
 * - 若退出重进时任务仍在运行，立即通过 GET /run/stream 重放已缓冲事件并实时续接流
 * - 运行期间按文件变更事件即时更新工作区文件列表，无需等整轮完成
 */
export function useProjectRun(pid: MaybeRefOrGetter<string>, options: UseProjectRunOptions = {}): {
  detail: Ref<ProjectDetail | null>;
  loading: Ref<boolean>;
  stopping: Ref<boolean>;
  titleGenerating: ComputedRef<boolean>;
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
  const projectTitles = useProjectTitlesStore();

  const detail = ref<ProjectDetail | null>(null);
  const loading = ref(true);
  const stopping = ref(false);
  const titleGenerating = computed(() => {
    const id = toValue(pid);
    if (!id) return false;
    if (projectTitles.isGenerating(id)) return true;
    return Boolean(detail.value?.project.auto_title) && !projectTitles.titleOf(id);
  });
  const userEntries = ref<UserEntry[]>([]);
  const mode = ref<Mode>(options.fixedMode ?? "engineer");
  const model = ref("");
  const models = ref<string[]>([]);
  const loadError = ref("");

  let pollTimer: ReturnType<typeof setTimeout> | null = null;
  let filesSyncTimer: ReturnType<typeof setTimeout> | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let stopCheckTimer: ReturnType<typeof setTimeout> | null = null;
  let stopRequestInFlight = false;
  let streamController: AbortController | null = null;
  let unmounted = false;
  let userSeq = 0;
  let epoch = 0;

  const currentPid = () => toValue(pid);
  const isStale = (expectedEpoch: number, expectedPid: string) =>
    unmounted || expectedEpoch !== epoch || currentPid() !== expectedPid;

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

  function clearStopCheckTimer() {
    if (stopCheckTimer) {
      clearTimeout(stopCheckTimer);
      stopCheckTimer = null;
    }
  }

  function resetStopping() {
    clearStopCheckTimer();
    stopRequestInFlight = false;
    stopping.value = false;
  }

  async function refreshWorkspaceFiles(expectedEpoch = epoch, expectedPid = currentPid()) {
    if (isStale(expectedEpoch, expectedPid) || !detail.value) return;
    try {
      const res = await listProjectFiles(expectedPid);
      if (isStale(expectedEpoch, expectedPid) || !detail.value) return;
      if (Array.isArray(res.files)) {
        detail.value = { ...detail.value, files: mergeWorkspaceFiles([], [], res.files) };
      }
    } catch {
      /* 运行期间偶发失败忽略，后续事件或收尾会再同步 */
    }
  }

  function scheduleFilesSync(expectedEpoch = epoch, expectedPid = currentPid()) {
    clearFilesSyncTimer();
    filesSyncTimer = setTimeout(() => {
      filesSyncTimer = null;
      void refreshWorkspaceFiles(expectedEpoch, expectedPid);
    }, FILES_SYNC_DEBOUNCE_MS);
  }

  function applyLiveModeFromFrame(frame: AguiFrame) {
    if (options.fixedMode || !frame || typeof frame !== "object") return;
    let nextMode: Mode | null = null;
    if (frame.type === "RUN_STARTED" && frame.mode === "team") {
      nextMode = "team";
    } else if (frame.type === "CUSTOM" && frame.name === "mode.escalated" && frame.value?.to === "team") {
      nextMode = "team";
    }
    if (nextMode && mode.value !== nextMode) {
      mode.value = nextMode;
      if (detail.value) {
        detail.value = {
          ...detail.value,
          project: { ...detail.value.project, mode: nextMode },
        };
      }
    }
  }

  function applyLiveFilesFromFrame(frame: AguiFrame, expectedEpoch: number, expectedPid: string) {
    applyLiveModeFromFrame(frame);
    if (!detail.value || !frame || typeof frame !== "object") return;
    if (frame.type === "CUSTOM" && frame.name === "project.title_updated") {
      const nextName = typeof frame.value?.name === "string" ? frame.value.name.trim() : "";
      if (nextName) {
        detail.value = {
          ...detail.value,
          project: { ...detail.value.project, name: nextName, auto_title: false },
        };
        projectTitles.applyTitleUpdate(expectedPid, nextName);
      }
      return;
    }
    if (frame.type === "CUSTOM" && frame.name === "files.changed") {
      const changed: string[] = Array.isArray(frame.value?.changed) ? frame.value.changed : [];
      const snapshot: string[] | null = Array.isArray(frame.value?.files)
        ? frame.value.files
        : null;
      const nextFiles = mergeWorkspaceFiles(detail.value.files, changed, snapshot);
      detail.value = { ...detail.value, files: nextFiles };
      if (snapshot === null) {
        scheduleFilesSync(expectedEpoch, expectedPid);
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
          tool.toolName === "MultiEdit")
      ) {
        scheduleFilesSync(expectedEpoch, expectedPid);
      }
    }
  }

  async function loadDetailInternal(reattachRetry: number, expectedEpoch = epoch, expectedPid = currentPid()) {
    abortStream();
    stopPolling();
    clearFilesSyncTimer();
    const d = await getProject(expectedPid);
    if (isStale(expectedEpoch, expectedPid)) return;
    const syncedTitle = projectTitles.titleOf(expectedPid);
    if (d.project.auto_title && syncedTitle) {
      d.project = { ...d.project, name: syncedTitle, auto_title: false };
    } else if (!d.project.auto_title && d.project.name) {
      projectTitles.applyTitleUpdate(expectedPid, d.project.name);
    }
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
      void attachActiveRun(reattachRetry, expectedEpoch, expectedPid);
    } else {
      resetStopping();
    }
  }

  async function loadDetail() {
    const expectedEpoch = epoch;
    const expectedPid = currentPid();
    loading.value = true;
    try {
      await loadDetailInternal(0, expectedEpoch, expectedPid);
    } finally {
      if (!isStale(expectedEpoch, expectedPid)) {
        loading.value = false;
      }
    }
  }

  async function attachActiveRun(retryCount: number, expectedEpoch: number, expectedPid: string) {
    if (isStale(expectedEpoch, expectedPid)) return;
    abortStream();
    stopPolling();
    const controller = new AbortController();
    streamController = controller;
    let sawTerminal = false;
    try {
      const res = await fetch(`/api/projects/${expectedPid}/run/stream`, {
        signal: controller.signal,
      });
      if (isStale(expectedEpoch, expectedPid)) return;
      if (res.status === 204) {
        await loadDetailInternal(0, expectedEpoch, expectedPid);
        return;
      }
      if (!res.ok) {
        startPolling(expectedEpoch, expectedPid);
        return;
      }
      for await (const frame of parseSSEStream(res)) {
        if (isStale(expectedEpoch, expectedPid)) return;
        agui.dispatch(frame);
        applyLiveFilesFromFrame(frame, expectedEpoch, expectedPid);
        if (frame.type === "RUN_FINISHED" || frame.type === "RUN_ERROR") {
          sawTerminal = true;
        }
      }
    } catch {
      if (isStale(expectedEpoch, expectedPid) || controller.signal.aborted) return;
    } finally {
      if (streamController === controller) {
        streamController = null;
      }
    }

    if (isStale(expectedEpoch, expectedPid)) return;
    if (sawTerminal) {
      await loadDetailInternal(0, expectedEpoch, expectedPid);
      return;
    }
    // 非预期断流：先查运行态，未结束则短暂退避重连，避免退回空白等待
    try {
      const status = await getRunStatus(expectedPid);
      if (isStale(expectedEpoch, expectedPid)) return;
      if (!status.active) {
        await loadDetailInternal(0, expectedEpoch, expectedPid);
        return;
      }
    } catch {
      /* 继续走降级逻辑 */
    }
    if (retryCount < MAX_REATTACH_RETRIES) {
      retryTimer = setTimeout(() => {
        retryTimer = null;
        void loadDetailInternal(retryCount + 1, expectedEpoch, expectedPid);
      }, REATTACH_RETRY_MS);
    } else {
      startPolling(expectedEpoch, expectedPid);
    }
  }

  function startPolling(expectedEpoch = epoch, expectedPid = currentPid()) {
    stopPolling();
    pollTimer = setTimeout(async () => {
      if (isStale(expectedEpoch, expectedPid)) return;
      try {
        const status = await getRunStatus(expectedPid);
        if (isStale(expectedEpoch, expectedPid)) return;
        if (!status.active) {
          await loadDetailInternal(0, expectedEpoch, expectedPid);
          return;
        }
        await refreshWorkspaceFiles(expectedEpoch, expectedPid);
      } catch {
        /* 网络抖动继续轮询 */
      }
      if (!isStale(expectedEpoch, expectedPid)) startPolling(expectedEpoch, expectedPid);
    }, POLL_MS);
  }

  async function sendChat(payload: ChatPayload) {
    if (loading.value || stopping.value || agui.runActive) return;
    const expectedEpoch = epoch;
    const expectedPid = currentPid();
    resetStopping();
    abortStream();
    stopPolling();
    clearFilesSyncTimer();
    const body: ChatPayload = options.fixedMode ? { ...payload, mode: options.fixedMode } : payload;
    if (detail.value?.project.auto_title && !body.bugfix && body.message.trim()) {
      void projectTitles.startAutoTitle(expectedPid, {
        message: body.message,
        mode: body.mode,
        model: body.model,
        byok: body.byok,
      });
    }
    userEntries.value.push({
      key: --userSeq,
      text: body.message,
      turn: agui.turnCount + 1,
    });
    const frames: AguiFrame[] = [];
    const controller = new AbortController();
    streamController = controller;
    try {
      const res = await fetch(`/api/projects/${expectedPid}/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      if (isStale(expectedEpoch, expectedPid)) return;
      if (!res.ok) {
        agui.dispatch({
          type: "RUN_ERROR",
          message: res.status === 409 ? "该项目已有进行中的任务" : `请求失败（${res.status}）`,
        });
        return;
      }
      for await (const frame of parseSSEStream(res)) {
        if (isStale(expectedEpoch, expectedPid)) return;
        frames.push(frame);
        agui.dispatch(frame);
        applyLiveFilesFromFrame(frame, expectedEpoch, expectedPid);
      }
    } catch {
      if (isStale(expectedEpoch, expectedPid) || controller.signal.aborted) return;
      agui.dispatch({ type: "RUN_ERROR", message: "连接中断" });
      return;
    } finally {
      if (streamController === controller) {
        streamController = null;
      }
      if (!isStale(expectedEpoch, expectedPid) && didTurnStart(frames)) {
        await loadDetailInternal(0, expectedEpoch, expectedPid);
      }
    }
  }

  function scheduleStopConfirmation(
    expectedEpoch: number,
    expectedPid: string,
    delayMs = 1500,
  ) {
    clearStopCheckTimer();
    stopCheckTimer = setTimeout(() => {
      stopCheckTimer = null;
      if (isStale(expectedEpoch, expectedPid) || !stopping.value) return;
      void (async () => {
        try {
          const status = await getRunStatus(expectedPid);
          if (isStale(expectedEpoch, expectedPid)) return;
          if (!status.active) {
            await loadDetailInternal(0, expectedEpoch, expectedPid);
            if (!isStale(expectedEpoch, expectedPid)) {
              agui.runActive = false;
              resetStopping();
            }
            return;
          }
        } catch {
          /* 网络抖动继续确认，直到服务端真正终止 */
        }
        if (!isStale(expectedEpoch, expectedPid) && stopping.value) {
          scheduleStopConfirmation(expectedEpoch, expectedPid, 1500);
        }
      })();
    }, delayMs);
  }

  async function stop() {
    if (stopping.value || !agui.runActive) return;
    const expectedEpoch = epoch;
    const expectedPid = currentPid();
    stopping.value = true;
    stopRequestInFlight = true;
    clearStopCheckTimer();
    try {
      await stopProject(expectedPid);
      if (isStale(expectedEpoch, expectedPid)) return;
      stopRequestInFlight = false;
      if (!agui.runActive) {
        resetStopping();
        return;
      }
      // 后端 /stop 已返回但前端流可能还在收尾：先快速核验，若仍未完全终止则持续轮询，直到真正终止才解锁发送
      scheduleStopConfirmation(expectedEpoch, expectedPid, 300);
    } catch {
      /* 404 = 服务端已结束，确认拉取最新状态后再解锁 */
      if (isStale(expectedEpoch, expectedPid)) return;
      stopRequestInFlight = false;
      try {
        const status = await getRunStatus(expectedPid);
        if (isStale(expectedEpoch, expectedPid)) return;
        if (status.active) {
          scheduleStopConfirmation(expectedEpoch, expectedPid, 1500);
          return;
        }
        await loadDetailInternal(0, expectedEpoch, expectedPid);
      } catch {
        agui.runActive = false;
      }
      if (!isStale(expectedEpoch, expectedPid)) {
        resetStopping();
      }
    }
  }

  async function bootstrapProject(targetPid: string) {
    const myEpoch = ++epoch;
    resetStopping();
    abortStream();
    stopPolling();
    clearFilesSyncTimer();
    detail.value = null;
    loading.value = true;
    userEntries.value = [];
    loadError.value = "";
    agui.reset();
    try {
      await loadDetailInternal(0, myEpoch, targetPid);
    } catch {
      if (!isStale(myEpoch, targetPid)) {
        loadError.value = "后端暂未连接";
      }
      return;
    } finally {
      if (!isStale(myEpoch, targetPid)) {
        loading.value = false;
      }
    }
    const first = pending.take(targetPid);
    if (first && !isStale(myEpoch, targetPid)) {
      await sendChat({
        message: first,
        mode: mode.value,
        model: model.value || null,
        byok: readByok(),
      });
    }
  }

  watch(
    () => agui.runActive,
    (active) => {
      if (!active && !stopRequestInFlight) {
        resetStopping();
      }
    },
  );

  watch(
    () => projectTitles.titleOf(currentPid()),
    (nextTitle) => {
      if (!nextTitle || !detail.value) return;
      if (detail.value.project.name !== nextTitle || detail.value.project.auto_title) {
        detail.value = {
          ...detail.value,
          project: { ...detail.value.project, name: nextTitle, auto_title: false },
        };
      }
    },
  );

  onMounted(async () => {
    byok.refresh();
    const modelsTask = listModels()
      .then((res) => {
        if (!unmounted) models.value = res.models;
      })
      .catch(() => {
        if (!unmounted) models.value = [];
      });
    await Promise.all([modelsTask, bootstrapProject(currentPid())]);
  });

  watch(currentPid, (nextPid, prevPid) => {
    if (!nextPid || nextPid === prevPid) return;
    void bootstrapProject(nextPid);
  });

  onBeforeUnmount(() => {
    unmounted = true;
    epoch++;
    resetStopping();
    abortStream();
    stopPolling();
    clearFilesSyncTimer();
  });

  return {
    detail,
    loading,
    stopping,
    titleGenerating,
    userEntries,
    mode,
    model,
    models,
    loadError,
    loadDetail,
    sendChat,
    stop,
  };
}
