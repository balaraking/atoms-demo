<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";

import { useAguiStore } from "../stores/agui";
import type { PreviewError } from "../types";

const props = defineProps<{
  pid: string;
  mobile?: boolean;
  reloadTick?: number;
}>();

const emit = defineEmits<{ autofix: [errors: PreviewError[]] }>();

const agui = useAguiStore();
const iframeKey = ref(0);
const reloadTimer: ReturnType<typeof setTimeout> | null = null;

function reload() {
  iframeKey.value++;
}

let debounceTimer: ReturnType<typeof setTimeout> | null = null;
watch(
  () => agui.filesChanged,
  () => {
    if (agui.filesChanged.length === 0) return;
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(reload, 500);
  },
);

watch(
  () => agui.runActive,
  (active, was) => {
    if (was && !active) {
      if (debounceTimer) clearTimeout(debounceTimer);
      setTimeout(reload, 300);
    }
  },
);

watch(
  () => [agui.previewNonce, props.reloadTick],
  () => reload(),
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
  window.removeEventListener("message", onPreviewMessage);
  if (debounceTimer) clearTimeout(debounceTimer);
  if (reloadTimer) clearTimeout(reloadTimer);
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
      v-if="agui.errors.length > 0"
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

    <!-- Full-Bleed Preview Frame (matching image_ee120d4b.png) -->
    <div
      class="flex-1 flex items-stretch justify-center overflow-hidden"
      :class="mobile ? 'bg-[#F4F4F5] px-4' : 'bg-white'"
    >
      <iframe
        :key="iframeKey"
        :src="`/preview/${pid}/`"
        sandbox="allow-scripts allow-forms allow-pointer-lock"
        :class="frameClasses"
        class="h-full bg-white transition-all"
        title="应用实时预览"
      ></iframe>
    </div>
  </div>
</template>
