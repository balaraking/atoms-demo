<script setup lang="ts">
import { computed } from "vue";

import {
  formatDriverLabel,
  formatIdleRemaining,
  formatStatusLabel,
  resolveEffectivePreviewMode,
} from "../sandboxState";
import type { PreviewModePreference, SandboxStatus } from "../types";

const props = defineProps<{
  status: SandboxStatus | null;
  loading?: boolean;
  actionBusy: "start" | "restart" | "stop" | null;
  actionError?: string | null;
  previewPreference: PreviewModePreference;
  showPreviewSwitcher?: boolean;
  isDynamicProject?: boolean;
}>();

const emit = defineEmits<{
  start: [];
  restart: [];
  stop: [];
  openTerminal: [];
  "update:previewPreference": [pref: PreviewModePreference];
}>();

const lifecycle = computed(() => props.status?.status ?? "stopped");
const isRunning = computed(() => lifecycle.value === "running");
const isTransitioning = computed(
  () => lifecycle.value === "starting" || lifecycle.value === "stopping" || props.actionBusy !== null,
);

const statusText = computed(() => formatStatusLabel(lifecycle.value));
const driverText = computed(() =>
  formatDriverLabel(props.status?.driver ?? props.status?.available_driver),
);
const idleText = computed(() =>
  isRunning.value ? formatIdleRemaining(props.status?.idle_remaining_sec) : "",
);

const effectiveChannel = computed(() =>
  resolveEffectivePreviewMode({
    preference: props.previewPreference,
    sandboxStatus: props.status?.status,
    sandboxPreviewReady: Boolean(props.status?.preview_ready),
    isDynamicProject: props.isDynamicProject,
  }),
);

const runtimeLabel = computed(() => {
  const kind = props.status?.runtime_kind;
  if (kind === "python") return "Python 后端";
  if (kind === "node") return "Node 服务";
  if (props.isDynamicProject) return "全栈项目";
  return "";
});

const statusToneClass = computed(() => {
  switch (lifecycle.value) {
    case "running":
      return "text-[#15803D]";
    case "starting":
    case "stopping":
      return "text-[#B45309]";
    case "error":
      return "text-[#DC2626]";
    default:
      return "text-[#52525B]";
  }
});

const PREF_OPTIONS: { key: PreviewModePreference; label: string }[] = [
  { key: "auto", label: "自动" },
  { key: "static", label: "静态" },
  { key: "sandbox", label: "沙箱" },
];
</script>

<template>
  <div
    class="min-h-10 px-3.5 py-1.5 flex flex-wrap items-center justify-between gap-2 border-b border-[#EBEBEF] bg-[#FAFAFB] text-[12px] shrink-0"
    aria-label="独立沙箱控制栏"
  >
    <!-- Left: Clean unboxed live status & runtime metadata -->
    <div class="flex items-center gap-2 min-w-0 flex-wrap">
      <span
        class="inline-flex items-center gap-1.5 font-medium whitespace-nowrap"
        :class="statusToneClass"
      >
        <span
          v-if="isTransitioning"
          class="w-3 h-3 rounded-full border-[1.5px] border-current border-t-transparent animate-spin shrink-0"
          aria-hidden="true"
        ></span>
        <span
          v-else-if="isRunning"
          class="w-1.5 h-1.5 rounded-full bg-[#16A34A] shrink-0"
          aria-hidden="true"
        ></span>
        <span>{{ statusText }}</span>
      </span>

      <span class="text-[#D4D4D8]" aria-hidden="true">·</span>
      <span class="text-[#52525B] whitespace-nowrap">{{ driverText }}</span>

      <template v-if="runtimeLabel">
        <span class="text-[#D4D4D8]" aria-hidden="true">·</span>
        <span class="text-[#2563EB] font-medium whitespace-nowrap">{{ runtimeLabel }}</span>
      </template>

      <template v-if="isRunning && status?.preview_port">
        <span class="text-[#D4D4D8]" aria-hidden="true">·</span>
        <span class="font-mono text-[#52525B] tabular-nums whitespace-nowrap">
          :{{ status.preview_port }}
        </span>
      </template>

      <template v-if="idleText">
        <span class="hidden xl:inline text-[#D4D4D8]" aria-hidden="true">·</span>
        <span class="hidden xl:inline text-[#71717A] tabular-nums whitespace-nowrap">
          {{ idleText }}
        </span>
      </template>

      <template v-if="showPreviewSwitcher">
        <span class="hidden lg:inline text-[#D4D4D8]" aria-hidden="true">·</span>
        <span class="hidden lg:inline text-[#71717A] whitespace-nowrap">
          {{
            effectiveChannel === "sandbox"
              ? "当前走沙箱反代"
              : effectiveChannel === "sandbox-stopped"
                ? "等待启动沙箱"
                : "当前走零延迟静态"
          }}
        </span>
      </template>

      <span
        v-if="actionError || status?.error_message"
        class="text-[#DC2626] truncate max-w-[260px]"
        :title="actionError || status?.error_message || ''"
      >
        {{ actionError || status?.error_message }}
      </span>
    </div>

    <!-- Right: Preview mode segmented control + lifecycle action buttons -->
    <div class="flex items-center gap-2 shrink-0">
      <div
        v-if="showPreviewSwitcher"
        class="inline-flex items-center gap-0.5 p-0.5 rounded-lg bg-[#EFEFF2]"
        role="tablist"
        aria-label="预览通道切换"
      >
        <button
          v-for="opt in PREF_OPTIONS"
          :key="opt.key"
          type="button"
          role="tab"
          :aria-selected="previewPreference === opt.key"
          class="px-2 py-0.5 rounded-md text-[11.5px] transition whitespace-nowrap shrink-0"
          :class="
            previewPreference === opt.key
              ? 'bg-white text-[#171717] font-medium shadow-xs'
              : 'text-[#52525B] hover:text-[#171717]'
          "
          @click="emit('update:previewPreference', opt.key)"
        >
          {{ opt.label }}
        </button>
      </div>

      <button
        v-if="!isRunning"
        type="button"
        :disabled="isTransitioning || loading"
        class="h-7 px-2.5 rounded-lg text-[12px] font-medium bg-[#171717] text-white hover:bg-[#27272A] disabled:opacity-50 transition inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
        @click="emit('start')"
      >
        <span
          v-if="actionBusy === 'start' || lifecycle === 'starting'"
          class="w-3 h-3 rounded-full border-[1.5px] border-white/40 border-t-white animate-spin"
          aria-hidden="true"
        ></span>
        <span>{{ actionBusy === "start" || lifecycle === "starting" ? "启动中…" : "启动沙箱" }}</span>
      </button>

      <template v-else>
        <button
          type="button"
          :disabled="isTransitioning"
          class="h-7 px-2.5 rounded-lg text-[12px] font-medium border border-[#E4E4E7] bg-white text-[#27272A] hover:bg-[#F4F4F5] disabled:opacity-50 transition inline-flex items-center gap-1 whitespace-nowrap shrink-0"
          @click="emit('restart')"
        >
          <span>{{ actionBusy === "restart" ? "重启中…" : "重启" }}</span>
        </button>
        <button
          type="button"
          :disabled="isTransitioning"
          class="h-7 px-2.5 rounded-lg text-[12px] font-medium border border-[#FECACA] bg-white text-[#DC2626] hover:bg-[#FEF2F2] disabled:opacity-50 transition inline-flex items-center gap-1 whitespace-nowrap shrink-0"
          @click="emit('stop')"
        >
          <span>{{ actionBusy === "stop" ? "停止中…" : "停止" }}</span>
        </button>
      </template>

      <button
        type="button"
        class="h-7 px-2 rounded-lg text-[12px] text-[#52525B] hover:text-[#171717] hover:bg-[#EFEFF2] transition whitespace-nowrap shrink-0"
        @click="emit('openTerminal')"
      >
        控制台
      </button>
    </div>
  </div>
</template>
