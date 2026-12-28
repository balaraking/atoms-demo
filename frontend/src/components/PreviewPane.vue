<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, toRef, watch } from "vue";

import { getPreviewStorage, savePreviewStorage } from "../api";
import { usePreviewReload } from "../composables/usePreviewReload";
import {
  hasIndexHtml,
  probePreviewReady,
  resolvePreviewPlaceholder,
  shouldShowPreviewFrame,
} from "../previewState";
import {
  PREVIEW_STORAGE_SOURCE,
  applyStorageMessage,
  pickNewerSnapshot,
  readLocalPreviewStorage,
  sanitizeStorageData,
  writeLocalPreviewStorage,
} from "../previewStorage";
import { useAguiStore } from "../stores/agui";
import type { PreviewError } from "../types";

const props = withDefaults(
  defineProps<{
    pid: string;
    files?: string[];
    loading?: boolean;
    mobile?: boolean;
    reloadTick?: number;
  }>(),
  { files: () => [], loading: false, mobile: false, reloadTick: 0 },
);

const emit = defineEmits<{ autofix: [errors: PreviewError[]] }>();

const agui = useAguiStore();
const { reloadTick } = usePreviewReload(toRef(props, "reloadTick"));

const iframeEl = ref<HTMLIFrameElement | null>(null);
const probeOk = ref(false);
const frameKey = ref(0);
let probeController: AbortController | null = null;

// Per-project sandboxed storage state mirrored to host localStorage + server
let storageData: Record<string, string> = Object.create(null);
let storageUpdatedAt = 0;
let storagePid = "";
let storageDirty = false;
let storageSaveTimer: ReturnType<typeof setTimeout> | null = null;

const hasIndex = computed(() => hasIndexHtml(props.files));
const showFrame = computed(() =>
  shouldShowPreviewFrame({ hasIndex: hasIndex.value, probeOk: probeOk.value }),
);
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
  abortProbe();
  if (!hasIndex.value) {
    probeOk.value = false;
    return;
  }
  const controller = new AbortController();
  probeController = controller;
  const [ok] = await Promise.all([
    probePreviewReady(targetPid, controller.signal),
    syncStorageBeforeLoad(targetPid),
  ]);
  if (controller.signal.aborted || probeController !== controller || props.pid !== targetPid) return;
  probeController = null;
  probeOk.value = ok;
  if (ok) {
    frameKey.value = nextTick;
  }
}

watch(
  () => props.pid,
  async (_nextPid, prevPid) => {
    if (prevPid && storagePid === prevPid && storageDirty) {
      await flushStorage(prevPid);
    }
    probeOk.value = false;
    frameKey.value = 0;
    void verifyPreview(reloadTick.value);
  },
);

watch(
  [hasIndex, reloadTick],
  ([indexPresent, tick]) => {
    if (!indexPresent) {
      abortProbe();
      probeOk.value = false;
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

  if (data.source !== "atoms-preview") return;
  agui.reportPreviewError({
    message: String(data.error?.message || "未知错误"),
    file: String(data.error?.file || ""),
    line: Number(data.error?.line || 0),
  });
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
    <!-- Runtime Error / AI Auto-Fix Banner -->
    <div
      v-if="showFrame && agui.errors.length > 0"
      class="flex items-center justify-between gap-2 px-4 py-2 bg-[#FEF2F2] border-b border-[#FECACA] shrink-0"
    >
      <span class="text-[13px] text-[#B91C1C] truncate">
        {{ agui.errors.length }} 个运行时错误：
        <span class="text-[12px] opacity-80">{{ agui.errors[0]?.message }}</span>
      </span>
      <div class="flex items-center gap-2 shrink-0">
        <button
          type="button"
          class="text-[12px] font-semibold px-3 py-1.5 rounded-lg bg-[#DC2626] text-white hover:bg-[#B91C1C] transition"
          @click="emit('autofix', agui.errors)"
        >
          AI Auto-Fix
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

    <!-- Full-Bleed Preview Frame or Clean Empty State -->
    <div
      v-if="showFrame"
      class="flex-1 flex items-stretch justify-center overflow-hidden"
      :class="mobile ? 'bg-[#F4F4F5] px-4' : 'bg-white'"
    >
      <iframe
        ref="iframeEl"
        :key="frameKey"
        :src="`/preview/${pid}/`"
        sandbox="allow-scripts allow-forms allow-pointer-lock"
        :class="frameClasses"
        class="h-full bg-white transition-all"
        title="应用实时预览"
      ></iframe>
    </div>

    <div
      v-else
      class="flex-1 flex items-center justify-center bg-white text-[13px] text-[#8E8E93]"
    >
      {{ placeholder }}
    </div>
  </div>
</template>
