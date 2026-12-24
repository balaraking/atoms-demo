<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";

import type { PreviewError } from "../types";
import { useAguiStore } from "../stores/agui";

const props = defineProps<{ pid: string }>();
const emit = defineEmits<{ autofix: [errors: PreviewError[]] }>();

const agui = useAguiStore();
const iframeKey = ref(0);
const mobile = ref(false);
const reloadTimer: ReturnType<typeof setTimeout> | null = null;

function reload() {
  iframeKey.value++;
}

// files.changed → 500ms 防抖刷新（预览在生成过程中逐文件点亮）
let debounceTimer: ReturnType<typeof setTimeout> | null = null;
watch(
  () => agui.filesChanged,
  () => {
    if (agui.filesChanged.length === 0) return;
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(reload, 500);
  },
);

// 轮结束后完整重载一次，并开启错误收集
watch(
  () => agui.runActive,
  (active, was) => {
    if (was && !active) {
      if (debounceTimer) clearTimeout(debounceTimer);
      setTimeout(reload, 300);
    }
  },
);

// 回滚 / Editor 保存后的整体重载请求
watch(
  () => agui.previewNonce,
  () => reload(),
);

function onPreviewMessage(event: MessageEvent) {
  const data = event.data;
  if (!data || typeof data !== "object" || data.source !== "atoms-preview") return;
  // Review Focus #5：runActive 期间静音（index.html 已写、src 未写时的 404 是常态）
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
  mobile.value
    ? "w-[420px] max-w-full mx-auto rounded-[2rem] border-4 border-neutral-300 dark:border-neutral-700"
    : "w-full rounded-lg border border-neutral-200 dark:border-neutral-800",
);
</script>

<template>
  <div class="h-full flex flex-col bg-neutral-50 dark:bg-neutral-900/50">
    <div
      v-if="agui.errors.length > 0"
      class="flex items-center justify-between gap-2 px-3 py-2 bg-red-50 dark:bg-red-950/60 border-b border-red-200 dark:border-red-900"
    >
      <span class="text-sm text-red-600 dark:text-red-400">
        ⚠ {{ agui.errors.length }} 个运行时错误
        <span class="text-xs opacity-70">{{ agui.errors[0]?.message }}</span>
      </span>
      <div class="flex items-center gap-2">
        <button
          class="text-xs font-semibold px-3 py-1.5 rounded-lg bg-red-600 text-white hover:bg-red-500"
          @click="emit('autofix', agui.errors)"
        >
          AI Auto-Fix
        </button>
        <button class="text-xs text-neutral-500 hover:text-neutral-800" @click="agui.clearErrors()">×</button>
      </div>
    </div>

    <div class="flex-1 flex items-stretch justify-center overflow-hidden p-3">
      <iframe
        :key="iframeKey"
        :src="`/preview/${pid}/`"
        sandbox="allow-scripts allow-forms allow-pointer-lock"
        :class="frameClasses"
        class="h-full bg-white shadow-sm transition-all"
        title="预览"
      ></iframe>
    </div>

    <div class="flex items-center justify-between px-3 py-2 border-t border-neutral-200 dark:border-neutral-800 text-sm">
      <div class="flex items-center gap-1">
        <button
          class="px-2.5 py-1 rounded-md hover:bg-neutral-200 dark:hover:bg-neutral-800"
          :class="!mobile ? 'bg-neutral-200 dark:bg-neutral-800' : ''"
          title="桌面视口"
          @click="mobile = false"
        >
          🖥
        </button>
        <button
          class="px-2.5 py-1 rounded-md hover:bg-neutral-200 dark:hover:bg-neutral-800"
          :class="mobile ? 'bg-neutral-200 dark:bg-neutral-800' : ''"
          title="移动视口"
          @click="mobile = true"
        >
          📱
        </button>
      </div>
      <div class="flex items-center gap-1">
        <button class="px-2.5 py-1 rounded-md hover:bg-neutral-200 dark:hover:bg-neutral-800" title="刷新预览" @click="reload">↻</button>
        <a
          :href="`/preview/${pid}/`"
          target="_blank"
          class="px-2.5 py-1 rounded-md hover:bg-neutral-200 dark:hover:bg-neutral-800"
          title="新窗口打开（同样受 CSP sandbox 隔离）"
        >
          ⤢
        </a>
        <a
          :href="`/api/projects/${pid}/export`"
          class="px-2.5 py-1 rounded-md hover:bg-neutral-200 dark:hover:bg-neutral-800"
          title="下载 zip"
        >
          ⬇
        </a>
      </div>
    </div>
  </div>
</template>
