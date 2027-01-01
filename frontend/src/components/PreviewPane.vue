<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, toRef, watch } from "vue";

import { getPreviewStorage, savePreviewStorage } from "../api";
import { MAX_AUTO_FIX_ATTEMPTS, type AutoFixStatus } from "../autoFixState";
import { usePreviewReload } from "../composables/usePreviewReload";
import {
  PREVIEW_META_SOURCE,
  hasIndexHtml,
  probePreviewReady,
  resolvePreviewPlaceholder,
  resolveSandboxPreviewState,
  shouldShowPreviewFrame,
  type PreviewPageMeta,
} from "../previewState";
import {
  PREVIEW_STORAGE_SOURCE,
  applyStorageMessage,
  pickNewerSnapshot,
  readLocalPreviewStorage,
  sanitizeStorageData,
  writeLocalPreviewStorage,
} from "../previewStorage";
import {
  buildPreviewBaseUrl,
  isDynamicProjectFiles,
  resolveEffectivePreviewMode,
} from "../sandboxState";
import { useAguiStore } from "../stores/agui";
import type { PreviewError, PreviewModePreference, SandboxStatus } from "../types";

const props = withDefaults(
  defineProps<{
    pid: string;
    files?: string[];
    loading?: boolean;
    mobile?: boolean;
    reloadTick?: number;
    sandboxStatus?: SandboxStatus | null;
    previewPreference?: PreviewModePreference;
    sandboxActionBusy?: "start" | "restart" | "stop" | null;
    userManuallyStopped?: boolean;
    autoFixStatus?: AutoFixStatus;
    autoFixAttempt?: number;
    maxAutoFixAttempts?: number;
    autoFixReason?: string;
    autoFixIsBlank?: boolean;
    gatewayReady?: boolean;
  }>(),
  {
    files: () => [],
    loading: false,
    mobile: false,
    reloadTick: 0,
    sandboxStatus: null,
    previewPreference: "auto",
    sandboxActionBusy: null,
    userManuallyStopped: false,
    autoFixStatus: "idle",
    autoFixAttempt: 0,
    maxAutoFixAttempts: MAX_AUTO_FIX_ATTEMPTS,
    autoFixReason: "",
    autoFixIsBlank: false,
    gatewayReady: true,
  },
);

const emit = defineEmits<{
  autofix: [errors: PreviewError[]];
  cancelAutofix: [];
  openApiConfig: [];
  previewUnreachable: [];
  startSandbox: [];
  switchStatic: [];
  openConsole: [];
  pageMeta: [meta: PreviewPageMeta];
}>();

const agui = useAguiStore();
const { reloadTick } = usePreviewReload(toRef(props, "reloadTick"));

const iframeEl = ref<HTMLIFrameElement | null>(null);
const probeOk = ref(false);
const probing = ref(false);
const iframeLoaded = ref(false);
const blankOverlayDismissed = ref(false);
const frameKey = ref(0);
let probeController: AbortController | null = null;

const blankScreenError = computed(
  () => agui.errors.find((e) => e.kind === "blank-screen") ?? null,
);
const isAutoFixing = computed(
  () => props.autoFixStatus === "scheduled" || props.autoFixStatus === "fixing",
);
const displayAutoFixAttempt = computed(() => {
  const next = props.autoFixStatus === "scheduled" ? props.autoFixAttempt + 1 : props.autoFixAttempt;
  return Math.min(props.maxAutoFixAttempts, Math.max(1, next));
});
const showAutoFixBlankOverlay = computed(
  () =>
    isAutoFixing.value &&
    (props.autoFixIsBlank || Boolean(blankScreenError.value) || isSandboxUnreachableState.value),
);
const showAutoFixTopBar = computed(
  () => isAutoFixing.value && !showAutoFixBlankOverlay.value && showFrame.value,
);
const showBlankScreenCard = computed(
  () =>
    !isAutoFixing.value &&
    showFrame.value &&
    iframeLoaded.value &&
    Boolean(blankScreenError.value) &&
    !blankOverlayDismissed.value,
);

// Per-project sandboxed storage state mirrored to host localStorage + server
let storageData: Record<string, string> = Object.create(null);
let storageUpdatedAt = 0;
let storagePid = "";
let storageDirty = false;
let storageSaveTimer: ReturnType<typeof setTimeout> | null = null;

const hasIndex = computed(() => hasIndexHtml(props.files));
const isDynamic = computed(() => isDynamicProjectFiles(props.files));
const effectiveChannel = computed(() =>
  resolveEffectivePreviewMode({
    preference: props.previewPreference,
    sandboxStatus: props.sandboxStatus?.status,
    sandboxPreviewReady: Boolean(props.sandboxStatus?.preview_ready),
    isDynamicProject: isDynamic.value,
  }),
);
const previewUrl = computed(() =>
  buildPreviewBaseUrl(props.pid, effectiveChannel.value === "sandbox" ? "sandbox" : "static"),
);
const canProbeCurrentChannel = computed(() =>
  effectiveChannel.value === "sandbox"
    ? Boolean(props.sandboxStatus?.preview_ready)
    : effectiveChannel.value === "static" && hasIndex.value,
);
const showFrame = computed(() =>
  effectiveChannel.value === "sandbox"
    ? probeOk.value
    : effectiveChannel.value === "static" &&
      shouldShowPreviewFrame({ hasIndex: hasIndex.value, probeOk: probeOk.value }),
);
const overlayState = computed(() =>
  resolveSandboxPreviewState({
    effectiveChannel: effectiveChannel.value,
    isDynamic: isDynamic.value,
    hasIndex: hasIndex.value,
    showFrame: showFrame.value,
    iframeLoaded: iframeLoaded.value,
    loading: props.loading,
    probing: probing.value,
    runActive: agui.runActive,
    sandboxStatus: props.sandboxStatus?.status,
    sandboxActionBusy: props.sandboxActionBusy,
    previewPreference: props.previewPreference,
    userManuallyStopped: props.userManuallyStopped,
  }),
);
const isSandboxStoppedState = computed(() => overlayState.value === "stopped");
const previewBusy = computed(() => overlayState.value === "loading");
const isSandboxUnreachableState = computed(() => overlayState.value === "unreachable");
watch(isSandboxUnreachableState, (unreachable, prev) => {
  if (unreachable && !prev) {
    emit("previewUnreachable");
  }
});
const loadingLabel = computed(() => {
  if (props.loading) return "正在加载项目…";
  if (agui.runActive && (effectiveChannel.value === "sandbox" || effectiveChannel.value === "sandbox-stopped")) {
    return "正在构建应用，完成后将自动启动沙箱预览…";
  }
  if (
    effectiveChannel.value === "sandbox-stopped" ||
    props.sandboxActionBusy === "start" ||
    props.sandboxActionBusy === "restart" ||
    props.sandboxStatus?.status === "starting"
  ) {
    return "正在启动独立沙箱与后端服务…";
  }
  return effectiveChannel.value === "sandbox"
    ? "正在连接独立沙箱预览…"
    : "正在加载预览页面…";
});
const placeholder = computed(() =>
  resolvePreviewPlaceholder({
    loading: props.loading,
    runActive: agui.runActive,
    kind: "app",
  }),
);

function abortProbe() {
  if (probeController) {
    probeController.abort();
    probeController = null;
  }
}

function clearStorageSaveTimer() {
  if (storageSaveTimer) {
    clearTimeout(storageSaveTimer);
    storageSaveTimer = null;
  }
}

async function flushStorage(targetPid = storagePid, keepalive = false) {
  clearStorageSaveTimer();
  if (!targetPid || !storageDirty) return;
  const payload = {
    data: sanitizeStorageData(storageData),
    updated_at: storageUpdatedAt,
  };
  storageDirty = false;
  try {
    await savePreviewStorage(targetPid, payload, keepalive ? { keepalive: true } : undefined);
  } catch {
    // Host localStorage already holds the latest snapshot for retry on next load
    if (targetPid === storagePid) {
      storageDirty = true;
    }
  }
}

function scheduleStorageFlush(targetPid: string) {
  clearStorageSaveTimer();
  storageSaveTimer = setTimeout(() => {
    storageSaveTimer = null;
    void flushStorage(targetPid);
  }, 200);
}

async function syncStorageBeforeLoad(targetPid: string) {
  if (!targetPid) return;
  const isSamePid = storagePid === targetPid;
  if (isSamePid && storageDirty) {
    await flushStorage(targetPid);
  } else if (!isSamePid) {
    clearStorageSaveTimer();
    storagePid = targetPid;
    storageDirty = false;
    storageData = Object.create(null);
    storageUpdatedAt = 0;
  }

  const localSnap = readLocalPreviewStorage(targetPid);
  let remoteSnap = null;
  try {
    remoteSnap = await getPreviewStorage(targetPid);
  } catch {
    // Fall back to local backup if server is momentarily unavailable
  }
  const { chosen, needsPush } = pickNewerSnapshot(localSnap, remoteSnap);
  if (storagePid !== targetPid) return;
  storageData = sanitizeStorageData(chosen.data);
  storageUpdatedAt = chosen.updated_at;
  if (Object.keys(storageData).length > 0 || storageUpdatedAt > 0) {
    writeLocalPreviewStorage(targetPid, { data: storageData, updated_at: storageUpdatedAt });
  }
  if (needsPush) {
    try {
      await savePreviewStorage(targetPid, { data: storageData, updated_at: storageUpdatedAt });
    } catch {
      storageDirty = true;
    }
  }
}

async function verifyPreview(nextTick: number) {
  const targetPid = props.pid;
  const targetChannel = effectiveChannel.value;
  const targetUrl = previewUrl.value;
  abortProbe();
  if (!canProbeCurrentChannel.value) {
    probing.value = false;
    probeOk.value = false;
    iframeLoaded.value = false;
    return;
  }
  const controller = new AbortController();
  probeController = controller;
  probing.value = true;
  const [ok] = await Promise.all([
    probePreviewReady(targetPid, controller.signal, fetch, targetUrl),
    syncStorageBeforeLoad(targetPid),
  ]);
  if (
    controller.signal.aborted ||
    probeController !== controller ||
    props.pid !== targetPid ||
    effectiveChannel.value !== targetChannel
  ) {
    return;
  }
  probeController = null;
  probing.value = false;
  probeOk.value = ok;
  if (ok) {
    if (frameKey.value !== nextTick || !showFrame.value) {
      iframeLoaded.value = false;
    }
    frameKey.value = nextTick;
  } else {
    iframeLoaded.value = false;
  }
}

watch(
  () => props.pid,
  async (_nextPid, prevPid) => {
    if (prevPid && storagePid === prevPid && storageDirty) {
      await flushStorage(prevPid);
    }
    probeOk.value = false;
    probing.value = false;
    iframeLoaded.value = false;
    blankOverlayDismissed.value = false;
    frameKey.value = 0;
    emit("pageMeta", { title: "", path: "", hash: "" });
    void verifyPreview(reloadTick.value);
  },
);

watch(
  [canProbeCurrentChannel, effectiveChannel, reloadTick],
  ([readyToProbe, _channel, tick]) => {
    if (!readyToProbe) {
      abortProbe();
      probing.value = false;
      probeOk.value = false;
      iframeLoaded.value = false;
      return;
    }
    void verifyPreview(tick);
  },
  { immediate: true },
);

function onPreviewMessage(event: MessageEvent) {
  const data = event.data;
  if (!data || typeof data !== "object") return;
  // Strictly accept storage & preview messages from our own sandboxed iframe instance
  if (!iframeEl.value || event.source !== iframeEl.value.contentWindow) return;

  if (data.source === PREVIEW_STORAGE_SOURCE) {
    if (!props.pid) return;
    if (storagePid !== props.pid) {
      storagePid = props.pid;
      const existing = readLocalPreviewStorage(props.pid);
      storageData = existing ? sanitizeStorageData(existing.data) : Object.create(null);
      storageUpdatedAt = existing?.updated_at ?? 0;
    }
    const { next, changed } = applyStorageMessage(storageData, data);
    if (!changed) return;
    storageData = next;
    storageUpdatedAt = Date.now();
    storageDirty = true;
    writeLocalPreviewStorage(props.pid, { data: storageData, updated_at: storageUpdatedAt });
    scheduleStorageFlush(props.pid);
    return;
  }

  if (data.source === PREVIEW_META_SOURCE) {
    emit("pageMeta", {
      title: String(data.title || ""),
      path: String(data.path || ""),
      hash: String(data.hash || ""),
    });
    return;
  }

  if (data.source !== "atoms-preview") return;
  if (!agui.runActive && showFrame.value) {
    agui.enableErrorCollection();
  }
  const rawKind = data.error?.kind;
  const kind: PreviewError["kind"] =
    rawKind === "blank-screen" || rawKind === "resource" || rawKind === "runtime"
      ? rawKind
      : undefined;
  const payload: PreviewError = {
    message: String(data.error?.message || "未知错误"),
    file: String(data.error?.file || ""),
    line: Number(data.error?.line || 0),
  };
  if (kind) {
    payload.kind = kind;
  }
  if (kind === "blank-screen") {
    blankOverlayDismissed.value = false;
  }
  agui.reportPreviewError(payload);
}

function onPageHide() {
  void flushStorage(storagePid, true);
}

onMounted(() => {
  window.addEventListener("message", onPreviewMessage);
  window.addEventListener("pagehide", onPageHide);
});
onBeforeUnmount(() => {
  abortProbe();
  void flushStorage(storagePid, true);
  window.removeEventListener("message", onPreviewMessage);
  window.removeEventListener("pagehide", onPageHide);
});

const frameClasses = computed(() =>
  props.mobile
    ? "w-[390px] max-w-full mx-auto my-4 rounded-[2rem] border-4 border-[#D4D4D8] shadow-sm"
    : "w-full h-full border-0",
);
</script>

<template>
  <div class="h-full flex flex-col bg-white">
    <!-- Active Automatic Repair Top Bar (for non-blank runtime errors) -->
    <div
      v-if="showAutoFixTopBar"
      role="status"
      aria-live="polite"
      class="flex items-center justify-between gap-2 px-4 py-2 bg-[#EFF6FF] border-b border-[#BFDBFE] shrink-0"
    >
      <div class="flex items-center gap-2 min-w-0 text-[13px] text-[#1D4ED8]">
        <span
          class="w-3.5 h-3.5 rounded-full border-2 border-[#BFDBFE] border-t-[#2563EB] animate-spin shrink-0"
          aria-hidden="true"
        ></span>
        <span class="truncate">
          检测到预览报错，正在自动交给 Alex 修复（第 {{ displayAutoFixAttempt }}/{{ maxAutoFixAttempts }} 次）…
        </span>
      </div>
      <button
        type="button"
        class="text-[12px] font-medium px-2.5 py-1 rounded-lg border border-[#BFDBFE] bg-white text-[#1D4ED8] hover:bg-[#DBEAFE] transition shrink-0"
        @click="emit('cancelAutofix')"
      >
        停止修复
      </button>
    </div>

    <!-- Runtime Error / Fallback Banner (shown only when NOT auto-fixing) -->
    <div
      v-else-if="!isAutoFixing && showFrame && agui.errors.length > 0 && !showBlankScreenCard"
      class="flex items-center justify-between gap-2 px-4 py-2 bg-[#FEF2F2] border-b border-[#FECACA] shrink-0"
    >
      <span class="text-[13px] text-[#B91C1C] truncate">
        {{
          autoFixStatus === "exhausted"
            ? `已自动修复 ${maxAutoFixAttempts} 次，仍存在异常：`
            : blankScreenError
              ? "预览异常（白屏）："
              : `${agui.errors.length} 个运行时错误：`
        }}
        <span class="text-[12px] opacity-85">{{ (blankScreenError || agui.errors[0])?.message }}</span>
      </span>
      <div class="flex items-center gap-2 shrink-0">
        <button
          v-if="!gatewayReady"
          type="button"
          class="text-[12px] font-semibold px-3 py-1.5 rounded-lg bg-[#2563EB] text-white hover:bg-[#1D4ED8] transition"
          @click="emit('openApiConfig')"
        >
          配置 API Key
        </button>
        <button
          v-else
          type="button"
          class="text-[12px] font-semibold px-3 py-1.5 rounded-lg bg-[#DC2626] text-white hover:bg-[#B91C1C] transition"
          @click="emit('autofix', agui.errors)"
        >
          {{ autoFixStatus === "exhausted" ? "再次修复" : "交给 Alex 修复" }}
        </button>
        <button
          type="button"
          aria-label="关闭错误提示"
          class="text-[14px] text-[#71717A] hover:text-[#171717] px-1"
          @click="agui.clearErrors()"
        >
          ×
        </button>
      </div>
    </div>

    <!-- Full-Bleed Preview Frame or Loading/Empty State -->
    <div
      class="relative flex-1 flex items-stretch justify-center overflow-hidden"
      :class="showFrame && mobile ? 'bg-[#F4F4F5] px-4' : 'bg-white'"
    >
      <iframe
        v-if="showFrame"
        ref="iframeEl"
        :key="`${pid}:${effectiveChannel}:${frameKey}`"
        :src="previewUrl"
        sandbox="allow-scripts allow-forms allow-pointer-lock"
        :class="[frameClasses, iframeLoaded ? 'opacity-100' : 'opacity-0']"
        class="h-full bg-white transition-opacity duration-300"
        title="应用实时预览"
        @load="iframeLoaded = true; blankOverlayDismissed = false"
      ></iframe>

      <!-- Active Automatic Repair Overlay (triggered automatically, zero user click needed) -->
      <div
        v-if="showAutoFixBlankOverlay"
        role="status"
        aria-live="polite"
        class="absolute inset-0 z-20 flex items-center justify-center bg-white/94 backdrop-blur-[2px] px-6"
      >
        <div class="w-full max-w-[430px] rounded-2xl border border-[#BFDBFE] bg-white p-6 shadow-sm text-center space-y-3">
          <div class="flex justify-center">
            <span
              class="w-7 h-7 rounded-full border-2 border-[#DBEAFE] border-t-[#2563EB] animate-spin"
              aria-hidden="true"
            ></span>
          </div>
          <p class="text-[14.5px] font-semibold text-[#171717]">
            检测到预览未正常显示，正在自动修复
          </p>
          <p class="text-[12.5px] text-[#2563EB] font-medium">
            已自动交给 Alex 排查并修复（第 {{ displayAutoFixAttempt }}/{{ maxAutoFixAttempts }} 次），无需手动操作…
          </p>
          <p
            v-if="autoFixReason || blankScreenError?.message"
            class="text-[12.5px] text-[#52525B] leading-relaxed break-words"
          >
            {{ autoFixReason || blankScreenError?.message }}
          </p>
          <div class="flex items-center justify-center gap-2 pt-1">
            <button
              type="button"
              class="px-3.5 py-1.5 rounded-lg border border-[#E4E4E7] bg-white text-[#52525B] text-[12.5px] hover:bg-[#F4F4F5] transition"
              @click="emit('cancelAutofix')"
            >
              停止自动修复
            </button>
            <button
              v-if="isDynamic || sandboxStatus?.status"
              type="button"
              class="px-3.5 py-1.5 rounded-lg border border-[#E4E4E7] bg-white text-[#27272A] text-[12.5px] hover:bg-[#F4F4F5] transition"
              @click="emit('openConsole')"
            >
              查看控制台
            </button>
          </div>
        </div>
      </div>

      <!-- Blank-Screen Fallback Card (only when auto-fix exhausted, stopped, or API unconfigured) -->
      <div
        v-else-if="showBlankScreenCard && blankScreenError"
        role="alert"
        class="absolute inset-0 z-20 flex items-center justify-center bg-white/92 backdrop-blur-[2px] px-6"
      >
        <div class="relative w-full max-w-[420px] rounded-2xl border border-[#FECACA] bg-white p-6 shadow-sm text-center space-y-3">
          <button
            type="button"
            aria-label="忽略白屏提示"
            class="absolute top-3 right-3 h-7 w-7 rounded-lg text-[#71717A] hover:text-[#171717] hover:bg-[#F4F4F5] transition flex items-center justify-center"
            @click="blankOverlayDismissed = true"
          >
            ×
          </button>
          <p class="text-[14.5px] font-semibold text-[#171717]">
            {{
              autoFixStatus === "exhausted"
                ? `自动修复未完全恢复预览（已尝试 ${maxAutoFixAttempts} 次）`
                : "检测到预览页面白屏"
            }}
          </p>
          <p class="text-[13px] text-[#52525B] leading-relaxed break-words">
            {{ blankScreenError.message }}
          </p>
          <p v-if="!gatewayReady" class="text-[12px] text-[#71717A]">
            配置 API Key 后，系统将在检测到预览异常时自动交给 Alex 修复。
          </p>
          <div class="flex items-center justify-center gap-2 pt-1.5">
            <button
              v-if="!gatewayReady"
              type="button"
              class="px-4 py-2 rounded-lg bg-[#2563EB] text-white text-[12.5px] font-medium hover:bg-[#1D4ED8] transition"
              @click="emit('openApiConfig')"
            >
              配置 API Key
            </button>
            <button
              v-else
              type="button"
              class="px-4 py-2 rounded-lg bg-[#DC2626] text-white text-[12.5px] font-medium hover:bg-[#B91C1C] transition"
              @click="emit('autofix', agui.errors)"
            >
              {{ autoFixStatus === "exhausted" ? "再次交给 Alex 修复" : "交给 Alex 修复" }}
            </button>
            <button
              type="button"
              class="px-3.5 py-2 rounded-lg border border-[#E4E4E7] bg-white text-[#27272A] text-[12.5px] hover:bg-[#F4F4F5] transition"
              @click="emit('openConsole')"
            >
              查看控制台
            </button>
          </div>
        </div>
      </div>

      <!-- Sandbox Stopped State when user explicitly chose sandbox preview -->
      <div
        v-if="isSandboxStoppedState"
        class="flex-1 flex flex-col items-center justify-center bg-white px-6 text-center gap-3"
      >
        <p class="text-[14px] font-medium text-[#171717]">独立执行沙箱尚未启动</p>
        <p class="text-[13px] text-[#71717A] max-w-[380px] leading-relaxed">
          点击下方按钮将按需启动项目独立运行时，并通过安全反向代理加载实时预览；空闲超时后自动休眠并保留全部工作区文件。
        </p>
        <div class="flex items-center gap-2 pt-1">
          <button
            type="button"
            :disabled="sandboxActionBusy !== null"
            class="px-4 py-2 rounded-lg bg-[#171717] text-white text-[12.5px] font-medium hover:bg-[#27272A] disabled:opacity-50 transition inline-flex items-center gap-1.5"
            @click="emit('startSandbox')"
          >
            <span
              v-if="sandboxActionBusy === 'start' || sandboxStatus?.status === 'starting'"
              class="w-3.5 h-3.5 rounded-full border-2 border-white/40 border-t-white animate-spin"
              aria-hidden="true"
            ></span>
            <span>{{ sandboxActionBusy === "start" ? "正在启动沙箱…" : "启动独立沙箱并预览" }}</span>
          </button>
          <button
            v-if="hasIndex"
            type="button"
            class="px-3.5 py-2 rounded-lg border border-[#E4E4E7] bg-white text-[#27272A] text-[12.5px] hover:bg-[#F4F4F5] transition"
            @click="emit('switchStatic')"
          >
            切回静态预览
          </button>
        </div>
      </div>

      <!-- Smooth Loading Overlay while fetching project, probing preview, or waiting for iframe -->
      <div
        v-else-if="previewBusy"
        role="status"
        aria-live="polite"
        :aria-label="loadingLabel"
        class="absolute inset-0 z-10 flex flex-col bg-white"
      >
        <div class="h-[2px] w-full bg-[#F1F1F4] overflow-hidden shrink-0">
          <div class="h-full bg-[#6393F8] rounded-full atoms-indeterminate"></div>
        </div>

        <div class="flex-1 flex flex-col items-center justify-center p-8 gap-6">
          <!-- Subtle wireframe skeleton hinting at the incoming page -->
          <div class="w-full max-w-[460px] rounded-2xl border border-[#ECECEF] bg-[#FAFAFB] p-5 space-y-4">
            <div class="flex items-center justify-between gap-4">
              <div class="h-3.5 w-28 rounded-md atoms-shimmer"></div>
              <div class="flex gap-1.5">
                <div class="h-2.5 w-10 rounded-full atoms-shimmer"></div>
                <div class="h-2.5 w-10 rounded-full atoms-shimmer"></div>
              </div>
            </div>
            <div class="h-28 w-full rounded-xl atoms-shimmer"></div>
            <div class="grid grid-cols-3 gap-3">
              <div class="h-12 rounded-lg atoms-shimmer"></div>
              <div class="h-12 rounded-lg atoms-shimmer"></div>
              <div class="h-12 rounded-lg atoms-shimmer"></div>
            </div>
          </div>

          <div class="inline-flex items-center gap-2 text-[13px] text-[#71717A]">
            <span
              class="w-4 h-4 rounded-full border-2 border-[#E4E4E7] border-t-[#6393F8] animate-spin shrink-0"
              aria-hidden="true"
            ></span>
            <span>{{ loadingLabel }}</span>
          </div>
        </div>
      </div>

      <!-- Sandbox Running but Preview Probe Failed -->
      <div
        v-else-if="isSandboxUnreachableState"
        class="flex-1 flex flex-col items-center justify-center bg-white px-6 text-center gap-3"
      >
        <p class="text-[14px] font-medium text-[#171717]">沙箱已启动，但预览页面暂时无法连接</p>
        <p class="text-[13px] text-[#71717A] max-w-[380px] leading-relaxed">
          请确认后端服务已正常响应首页请求，也可以打开控制台查看实时日志或重启沙箱后重试。
        </p>
        <div class="flex items-center gap-2 pt-1">
          <button
            type="button"
            class="px-4 py-2 rounded-lg bg-[#171717] text-white text-[12.5px] font-medium hover:bg-[#27272A] transition"
            @click="void verifyPreview(reloadTick + 1)"
          >
            重试连接
          </button>
          <button
            type="button"
            class="px-3.5 py-2 rounded-lg border border-[#E4E4E7] bg-white text-[#27272A] text-[12.5px] hover:bg-[#F4F4F5] transition"
            @click="emit('openConsole')"
          >
            查看控制台
          </button>
        </div>
      </div>

      <div
        v-else-if="!showFrame"
        class="flex-1 flex items-center justify-center bg-white text-[13px] text-[#8E8E93]"
      >
        {{ placeholder }}
      </div>
    </div>
  </div>
</template>
