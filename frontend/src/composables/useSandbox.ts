import { onBeforeUnmount, ref, watch, type MaybeRefOrGetter, toValue } from "vue";

import {
  clearSandboxLogs,
  execSandboxCommand,
  getSandboxLogs,
  getSandboxStatus,
  keepAliveSandbox,
  restartSandbox,
  startSandbox,
  stopSandbox,
} from "../api";
import type { SandboxExecResult, SandboxLogEntry, SandboxStatus } from "../types";

const MAX_CLIENT_LOGS = 1000;
const KEEPALIVE_INTERVAL_MS = 60_000;

export function useSandbox(
  pidSource: MaybeRefOrGetter<string>,
  keepAliveActive?: MaybeRefOrGetter<boolean>,
) {
  const status = ref<SandboxStatus | null>(null);
  const logs = ref<SandboxLogEntry[]>([]);
  const loading = ref(false);
  const actionBusy = ref<"start" | "restart" | "stop" | null>(null);
  const execBusy = ref(false);
  const lastExec = ref<SandboxExecResult | null>(null);
  const actionError = ref<string | null>(null);
  const streamConnected = ref(false);

  let es: EventSource | null = null;
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let currentPid = "";

  function closeStream() {
    if (es) {
      es.close();
      es = null;
    }
    streamConnected.value = false;
  }

  function stopKeepAlive() {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  }

  function pingKeepAlive(pid = currentPid) {
    if (!pid || status.value?.status !== "running") return;
    const isVisible = typeof document === "undefined" || document.visibilityState === "visible";
    const isBuilding = keepAliveActive ? Boolean(toValue(keepAliveActive)) : false;
    if (!isVisible && !isBuilding) return;
    void keepAliveSandbox(pid).catch(() => {});
  }

  function appendLog(entry: SandboxLogEntry) {
    const existing = logs.value;
    if (existing.length > 0 && existing[existing.length - 1]!.seq >= entry.seq) {
      if (existing.some((item) => item.seq === entry.seq)) return;
    }
    const next = [...existing, entry];
    logs.value = next.length > MAX_CLIENT_LOGS ? next.slice(next.length - MAX_CLIENT_LOGS) : next;
  }

  function connectStream(pid: string) {
    closeStream();
    if (!pid || typeof EventSource === "undefined") return;
    const source = new EventSource(`/api/projects/${encodeURIComponent(pid)}/sandbox/logs/stream`);
    es = source;

    source.addEventListener("open", () => {
      if (currentPid === pid) streamConnected.value = true;
    });
    source.addEventListener("status", (ev) => {
      if (currentPid !== pid) return;
      try {
        status.value = JSON.parse((ev as MessageEvent).data) as SandboxStatus;
      } catch {
        // ignore malformed event
      }
    });
    source.addEventListener("log", (ev) => {
      if (currentPid !== pid) return;
      try {
        appendLog(JSON.parse((ev as MessageEvent).data) as SandboxLogEntry);
      } catch {
        // ignore
      }
    });
    source.addEventListener("error", () => {
      if (currentPid === pid) streamConnected.value = false;
    });
  }

  async function refresh(pid = toValue(pidSource)) {
    if (!pid) return;
    loading.value = true;
    try {
      const [s, logResp] = await Promise.all([
        getSandboxStatus(pid),
        getSandboxLogs(pid).catch(() => ({ logs: [] })),
      ]);
      if (currentPid !== pid) return;
      status.value = s;
      logs.value = logResp.logs || [];
      actionError.value = null;
    } catch (err) {
      if (currentPid === pid) {
        actionError.value = err instanceof Error ? err.message : "加载沙箱状态失败";
      }
    } finally {
      if (currentPid === pid) loading.value = false;
    }
  }

  async function start(command?: string) {
    const pid = toValue(pidSource);
    if (!pid || actionBusy.value) return null;
    actionBusy.value = "start";
    actionError.value = null;
    try {
      const next = await startSandbox(pid, command ? { command } : undefined);
      if (currentPid === pid) status.value = next;
      return next;
    } catch (err) {
      actionError.value = err instanceof Error ? err.message : "启动沙箱失败";
      return null;
    } finally {
      actionBusy.value = null;
    }
  }

  async function restart(command?: string) {
    const pid = toValue(pidSource);
    if (!pid || actionBusy.value) return null;
    actionBusy.value = "restart";
    actionError.value = null;
    try {
      const next = await restartSandbox(pid, command ? { command } : undefined);
      if (currentPid === pid) status.value = next;
      return next;
    } catch (err) {
      actionError.value = err instanceof Error ? err.message : "重启沙箱失败";
      return null;
    } finally {
      actionBusy.value = null;
    }
  }

  async function stop() {
    const pid = toValue(pidSource);
    if (!pid || actionBusy.value) return null;
    actionBusy.value = "stop";
    actionError.value = null;
    try {
      const next = await stopSandbox(pid);
      if (currentPid === pid) status.value = next;
      return next;
    } catch (err) {
      actionError.value = err instanceof Error ? err.message : "停止沙箱失败";
      return null;
    } finally {
      actionBusy.value = null;
    }
  }

  async function exec(command: string) {
    const pid = toValue(pidSource);
    const clean = command.trim();
    if (!pid || !clean || execBusy.value) return null;
    execBusy.value = true;
    actionError.value = null;
    try {
      const result = await execSandboxCommand(pid, { command: clean, source: "terminal" });
      if (currentPid === pid) {
        lastExec.value = result;
        // 同步最新状态（如未启动命令触发了按需唤醒）
        void getSandboxStatus(pid)
          .then((s) => {
            if (currentPid === pid) status.value = s;
          })
          .catch(() => {});
      }
      return result;
    } catch (err) {
      actionError.value = err instanceof Error ? err.message : "命令执行失败";
      return null;
    } finally {
      execBusy.value = false;
    }
  }

  async function clearLogs() {
    const pid = toValue(pidSource);
    if (!pid) return;
    logs.value = [];
    try {
      await clearSandboxLogs(pid);
    } catch {
      // ignore
    }
  }

  function startKeepAlive() {
    stopKeepAlive();
    pollTimer = setInterval(() => {
      pingKeepAlive();
    }, KEEPALIVE_INTERVAL_MS);
  }

  watch(
    () => (keepAliveActive ? Boolean(toValue(keepAliveActive)) : false),
    (active) => {
      if (active) pingKeepAlive();
    },
  );

  function onVisibilityChange() {
    if (typeof document !== "undefined" && document.visibilityState === "visible") {
      pingKeepAlive();
    }
  }

  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", onVisibilityChange);
  }

  watch(
    () => toValue(pidSource),
    (nextPid) => {
      currentPid = nextPid;
      status.value = null;
      logs.value = [];
      lastExec.value = null;
      actionError.value = null;
      closeStream();
      if (!nextPid) return;
      void refresh(nextPid);
      connectStream(nextPid);
      startKeepAlive();
    },
    { immediate: true },
  );

  onBeforeUnmount(() => {
    currentPid = "";
    closeStream();
    stopKeepAlive();
    if (typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", onVisibilityChange);
    }
  });

  return {
    status,
    logs,
    loading,
    actionBusy,
    execBusy,
    lastExec,
    actionError,
    streamConnected,
    refresh,
    start,
    restart,
    stop,
    exec,
    clearLogs,
  };
}
