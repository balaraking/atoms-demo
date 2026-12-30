<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";

import {
  formatDriverLabel,
  formatIdleRemaining,
  formatLogTime,
  formatStatusLabel,
  pushCommandHistory,
} from "../sandboxState";
import type { SandboxExecResult, SandboxLogEntry, SandboxStatus } from "../types";

type SandboxStreamFilter = "all" | "stdout" | "stderr" | "system";

const props = withDefaults(
  defineProps<{
    sandboxStatus?: SandboxStatus | null;
    sandboxLogs?: SandboxLogEntry[];
    sandboxActionBusy?: "start" | "restart" | "stop" | null;
    sandboxExecBusy?: boolean;
    sandboxLastExec?: SandboxExecResult | null;
    sandboxError?: string | null;
  }>(),
  {
    sandboxStatus: null,
    sandboxLogs: () => [],
    sandboxActionBusy: null,
    sandboxExecBusy: false,
    sandboxLastExec: null,
    sandboxError: null,
  },
);

const emit = defineEmits<{
  startSandbox: [];
  restartSandbox: [];
  stopSandbox: [];
  execCommand: [command: string];
  clearSandboxLogs: [];
}>();

const listEl = ref<HTMLElement | null>(null);
const autoScroll = ref(true);
const streamFilter = ref<SandboxStreamFilter>("all");
const commandInput = ref("");
const commandHistory = ref<string[]>([]);
const historyIndex = ref(-1);

const STREAM_TABS: { key: SandboxStreamFilter; label: string }[] = [
  { key: "all", label: "全部" },
  { key: "stdout", label: "输出" },
  { key: "stderr", label: "错误" },
  { key: "system", label: "系统" },
];

const lifecycle = computed(() => props.sandboxStatus?.status ?? "stopped");
const isRunning = computed(() => lifecycle.value === "running");
const isTransitioning = computed(
  () =>
    lifecycle.value === "starting" ||
    lifecycle.value === "stopping" ||
    props.sandboxActionBusy !== null,
);
const statusText = computed(() => formatStatusLabel(lifecycle.value));
const driverText = computed(() =>
  formatDriverLabel(props.sandboxStatus?.driver ?? props.sandboxStatus?.available_driver),
);
const idleText = computed(() =>
  isRunning.value ? formatIdleRemaining(props.sandboxStatus?.idle_remaining_sec) : "",
);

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

const filteredLogs = computed(() =>
  props.sandboxLogs.filter((entry) =>
    streamFilter.value === "all" ? true : entry.stream === streamFilter.value,
  ),
);

watch(
  () => props.sandboxLogs.length,
  async () => {
    if (!autoScroll.value) return;
    await nextTick();
    listEl.value?.scrollTo({ top: listEl.value.scrollHeight });
  },
);

function onScroll() {
  const el = listEl.value;
  if (!el) return;
  autoScroll.value = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
}

function submitCommand(raw?: string) {
  const cmd = (raw ?? commandInput.value).trim();
  if (!cmd || props.sandboxExecBusy) return;
  commandHistory.value = pushCommandHistory(commandHistory.value, cmd);
  historyIndex.value = -1;
  if (raw === undefined) {
    commandInput.value = "";
  }
  autoScroll.value = true;
  emit("execCommand", cmd);
}

function onCommandKeydown(e: KeyboardEvent) {
  if (e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    submitCommand();
    return;
  }
  if (e.key === "ArrowUp") {
    if (commandHistory.value.length === 0) return;
    e.preventDefault();
    const nextIdx =
      historyIndex.value < 0
        ? commandHistory.value.length - 1
        : Math.max(0, historyIndex.value - 1);
    historyIndex.value = nextIdx;
    commandInput.value = commandHistory.value[nextIdx] || "";
    return;
  }
  if (e.key === "ArrowDown") {
    if (historyIndex.value < 0) return;
    e.preventDefault();
    if (historyIndex.value >= commandHistory.value.length - 1) {
      historyIndex.value = -1;
      commandInput.value = "";
    } else {
      historyIndex.value += 1;
      commandInput.value = commandHistory.value[historyIndex.value] || "";
    }
  }
}

const STREAM_CLASS: Record<SandboxLogEntry["stream"], string> = {
  stdout: "text-[#18181B]",
  stderr: "text-[#DC2626]",
  system: "text-[#2563EB]",
};

const SOURCE_LABEL: Record<SandboxLogEntry["source"], string> = {
  lifecycle: "生命周期",
  preview: "服务",
  exec: "终端",
  agent: "Agent",
};
</script>

<template>
  <div class="h-full flex flex-col bg-white text-[#27272A] font-mono text-[12px]">
    <!-- Single clean sandbox console header: status + stream filter + lifecycle actions -->
    <div class="min-h-10 py-1.5 flex flex-wrap items-center justify-between gap-2 px-4 border-b border-[#EBEBEF] bg-[#FAFAFB] text-[#71717A] shrink-0 font-sans">
      <div class="flex items-center gap-2 min-w-0 flex-wrap">
        <span
          class="inline-flex items-center gap-1.5 text-[12px] font-medium whitespace-nowrap"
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
        <span class="text-[12px] text-[#52525B] whitespace-nowrap">{{ driverText }}</span>

        <template v-if="isRunning && sandboxStatus?.preview_port">
          <span class="text-[#D4D4D8]" aria-hidden="true">·</span>
          <span class="font-mono text-[11.5px] text-[#52525B] tabular-nums whitespace-nowrap">
            :{{ sandboxStatus.preview_port }}
          </span>
        </template>

        <template v-if="idleText">
          <span class="hidden xl:inline text-[#D4D4D8]" aria-hidden="true">·</span>
          <span class="hidden xl:inline text-[11.5px] text-[#71717A] tabular-nums whitespace-nowrap">
            {{ idleText }}
          </span>
        </template>

        <div
          class="ml-1 inline-flex items-center gap-0.5 p-0.5 rounded-lg bg-[#EFEFF2] text-[11.5px]"
          role="tablist"
          aria-label="沙箱日志流筛选"
        >
          <button
            v-for="tab in STREAM_TABS"
            :key="tab.key"
            type="button"
            role="tab"
            :aria-selected="streamFilter === tab.key"
            class="px-2 py-0.5 rounded-md transition whitespace-nowrap"
            :class="
              streamFilter === tab.key
                ? 'bg-white text-[#171717] font-medium shadow-xs'
                : 'text-[#71717A] hover:text-[#171717]'
            "
            @click="streamFilter = tab.key"
          >
            {{ tab.label }}
          </button>
        </div>
      </div>

      <div class="flex items-center gap-1.5 shrink-0">
        <button
          v-if="sandboxLogs.length > 0"
          type="button"
          class="h-7 px-2 rounded-lg text-[11.5px] text-[#71717A] hover:text-[#171717] hover:bg-[#EFEFF2] transition whitespace-nowrap"
          @click="emit('clearSandboxLogs')"
        >
          清空
        </button>

        <button
          v-if="!isRunning"
          type="button"
          :disabled="isTransitioning"
          class="h-7 px-2.5 rounded-lg text-[12px] font-medium bg-[#171717] text-white hover:bg-[#27272A] disabled:opacity-50 transition inline-flex items-center gap-1.5 whitespace-nowrap"
          @click="emit('startSandbox')"
        >
          <span
            v-if="sandboxActionBusy === 'start' || lifecycle === 'starting'"
            class="w-3 h-3 rounded-full border-[1.5px] border-white/40 border-t-white animate-spin"
            aria-hidden="true"
          ></span>
          <span>{{ sandboxActionBusy === "start" || lifecycle === "starting" ? "启动中…" : "启动沙箱" }}</span>
        </button>

        <template v-else>
          <button
            type="button"
            :disabled="isTransitioning"
            class="h-7 px-2.5 rounded-lg text-[12px] font-medium border border-[#E4E4E7] bg-white text-[#27272A] hover:bg-[#F4F4F5] disabled:opacity-50 transition whitespace-nowrap"
            @click="emit('restartSandbox')"
          >
            {{ sandboxActionBusy === "restart" ? "重启中…" : "重启" }}
          </button>
          <button
            type="button"
            :disabled="isTransitioning"
            class="h-7 px-2.5 rounded-lg text-[12px] font-medium border border-[#FECACA] bg-white text-[#DC2626] hover:bg-[#FEF2F2] disabled:opacity-50 transition whitespace-nowrap"
            @click="emit('stopSandbox')"
          >
            {{ sandboxActionBusy === "stop" ? "停止中…" : "停止" }}
          </button>
        </template>
      </div>
    </div>

    <!-- Sandbox Logs Stream -->
    <div
      ref="listEl"
      class="flex-1 overflow-y-auto px-4 py-3 space-y-1.5"
      @scroll="onScroll"
    >
      <div
        v-if="sandboxLogs.length === 0"
        class="font-sans flex flex-col items-center justify-center py-12 text-center gap-3"
      >
        <p class="text-[13px] text-[#52525B] max-w-[380px] leading-relaxed">
          沙箱启动后，这里会实时输出服务日志、依赖安装进度与命令结果。
        </p>
        <button
          v-if="!isRunning"
          type="button"
          :disabled="isTransitioning"
          class="px-3.5 py-1.5 rounded-lg bg-[#171717] text-white text-[12.5px] font-medium hover:bg-[#27272A] disabled:opacity-50 transition"
          @click="emit('startSandbox')"
        >
          {{ sandboxActionBusy === "start" || lifecycle === "starting" ? "正在启动…" : "启动沙箱" }}
        </button>
      </div>

      <p
        v-else-if="filteredLogs.length === 0"
        class="font-sans text-[#8E8E93] pt-8 text-center text-[13px]"
      >
        当前筛选条件下没有日志
      </p>

      <div
        v-for="entry in filteredLogs"
        :key="entry.seq"
        class="flex items-start gap-2.5 leading-5"
        :class="STREAM_CLASS[entry.stream]"
      >
        <span class="text-[#A1A1AA] shrink-0 w-[62px] tabular-nums">
          {{ formatLogTime(entry.timestamp) }}
        </span>
        <span class="font-sans text-[11px] text-[#71717A] shrink-0 w-[52px]">
          {{ SOURCE_LABEL[entry.source] }}
        </span>
        <span class="min-w-0 whitespace-pre-wrap break-all">{{ entry.text }}</span>
      </div>
    </div>

    <button
      v-if="!autoScroll"
      type="button"
      class="m-2 px-3 py-1.5 rounded-lg bg-[#171717] text-white font-sans text-[12px] self-center hover:bg-[#27272A] transition"
      @click="autoScroll = true; listEl?.scrollTo({ top: listEl.scrollHeight })"
    >
      ↓ 回到最新
    </button>

    <!-- Interactive Command Execution Bar -->
    <form
      class="px-3.5 py-2 border-t border-[#EBEBEF] bg-[#FAFAFB] flex items-center gap-2 shrink-0"
      @submit.prevent="submitCommand()"
    >
      <span class="text-[#2563EB] font-semibold select-none shrink-0" aria-hidden="true">$</span>
      <input
        v-model="commandInput"
        type="text"
        aria-label="在沙箱内执行命令"
        placeholder="输入命令在沙箱内执行（如 ls -la、python3 -V，按 ↑↓ 翻历史）"
        :disabled="sandboxExecBusy"
        class="flex-1 min-w-0 bg-transparent text-[12.5px] text-[#171717] placeholder:text-[#A1A1AA] focus:outline-none disabled:opacity-60"
        @keydown="onCommandKeydown"
      />

      <span
        v-if="sandboxLastExec && !sandboxExecBusy"
        class="hidden sm:inline text-[11px] tabular-nums whitespace-nowrap"
        :class="sandboxLastExec.exit_code === 0 ? 'text-[#15803D]' : 'text-[#DC2626]'"
      >
        exit {{ sandboxLastExec.exit_code }} · {{ sandboxLastExec.duration_ms }}ms
      </span>

      <span
        v-if="sandboxError"
        class="hidden md:inline font-sans text-[11.5px] text-[#DC2626] truncate max-w-[180px]"
        :title="sandboxError"
      >
        {{ sandboxError }}
      </span>

      <button
        type="submit"
        :disabled="sandboxExecBusy || !commandInput.trim()"
        class="h-7 px-3 rounded-lg bg-[#171717] text-white font-sans text-[12px] font-medium hover:bg-[#27272A] disabled:opacity-45 transition inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
      >
        <span
          v-if="sandboxExecBusy"
          class="w-3 h-3 rounded-full border-[1.5px] border-white/40 border-t-white animate-spin"
          aria-hidden="true"
        ></span>
        <span>{{ sandboxExecBusy ? "执行中…" : "执行" }}</span>
      </button>
    </form>
  </div>
</template>
