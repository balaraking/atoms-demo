<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, toRef, watch } from "vue";

import { usePreviewReload } from "../composables/usePreviewReload";
import {
  hasIndexHtml,
  probePreviewReady,
  resolvePreviewPlaceholder,
  shouldShowPreviewFrame,
} from "../previewState";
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

const probeOk = ref(false);
const frameKey = ref(0);
let probeController: AbortController | null = null;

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

async function verifyPreview(nextTick: number) {
  abortProbe();
  if (!hasIndex.value) {
    probeOk.value = false;
    return;
  }
  const controller = new AbortController();
  probeController = controller;
  const ok = await probePreviewReady(props.pid, controller.signal);
  if (controller.signal.aborted || probeController !== controller) return;
  probeController = null;
  probeOk.value = ok;
  if (ok) {
    frameKey.value = nextTick;
  }
}

watch(
  () => props.pid,
  () => {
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
  if (!data || typeof data !== "object" || data.source !== "atoms-preview") return;
  agui.reportPreviewError({
    message: String(data.error?.message || "未知错误"),
    file: String(data.error?.file || ""),
    line: Number(data.error?.line || 0),
  });
}

onMounted(() => window.addEventListener("message", onPreviewMessage));
onBeforeUnmount(() => {
  abortProbe();
  window.removeEventListener("message", onPreviewMessage);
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
