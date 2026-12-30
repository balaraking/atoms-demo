<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";

import { formatLogTime, pushCommandHistory } from "../sandboxState";
import { useAguiStore, type TerminalEvent } from "../stores/agui";
import type { SandboxExecResult, SandboxLogEntry, SandboxStatus } from "../types";
import AgentBadge from "./AgentBadge.vue";

type SubView = "sandbox" | "agent";
type EventFilter = "all" | "tool" | "error" | "cage";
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
  execCommand: [command: string];
  clearSandboxLogs: [];
}>();

const agui = useAguiStore();
const subView = ref<SubView>("sandbox");

// ---- Sandbox console state ----
const sandboxListEl = ref<HTMLElement | null>(null);
const sandboxAutoScroll = ref(true);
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

const filteredSandboxLogs = computed(() =>
  props.sandboxLogs.filter((entry) =>
    streamFilter.value === "all" ? true : entry.stream === streamFilter.value,
  ),
);

watch(
  () => props.sandboxLogs.length,
  async () => {
    if (!sandboxAutoScroll.value) return;
    await nextTick();
    sandboxListEl.value?.scrollTo({ top: sandboxListEl.value.scrollHeight });
  },
);

function onSandboxScroll() {
  const el = sandboxListEl.value;
  if (!el) return;
  sandboxAutoScroll.value = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
}

function submitCommand(raw?: string) {
  const cmd = (raw ?? commandInput.value).trim();
  if (!cmd || props.sandboxExecBusy) return;
  commandHistory.value = pushCommandHistory(commandHistory.value, cmd);
  historyIndex.value = -1;
  if (raw === undefined) {
    commandInput.value = "";
  }
  sandboxAutoScroll.value = true;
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
  preview: "预览服务",
  exec: "终端",
  agent: "Agent",
};

// ---- Agent log state (preserved) ----
const listEl = ref<HTMLElement | null>(null);
const autoScroll = ref(true);
const kindFilter = ref<EventFilter>("all");
const agentFilter = ref("");

const FILTER_TABS: { key: EventFilter; label: string }[] = [
  { key: "all", label: "全部" },
  { key: "tool", label: "工具" },
  { key: "error", label: "错误" },
  { key: "cage", label: "安全拦截" },
];

const availableAgents = computed(() => {
  const set = new Set<string>();
  for (const e of agui.terminalEvents) {
    if (e.agent) set.add(e.agent);
  }
  return [...set].sort();
});

function matchesKind(e: TerminalEvent, filter: EventFilter): boolean {
  if (filter === "all") return true;
  if (filter === "tool") return e.kind === "tool" || e.kind === "tool_result";
  if (filter === "error") return e.kind === "error" || e.tone === "error" || e.status === "error";
  if (filter === "cage") return e.kind === "cage";
  return true;
}

const filteredEvents = computed(() =>
  agui.terminalEvents.filter((e) => {
    if (!matchesKind(e, kindFilter.value)) return false;
    if (agentFilter.value && e.agent !== agentFilter.value) return false;
    return true;
  }),
);

watch(
  () => agui.terminalEvents.length,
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

const SOURCE_BADGE: Record<string, string> = {
  tool: "text-[#171717]",
  tool_result: "text-[#71717A]",
  stage: "text-[#2563EB]",
  cage: "text-[#DC2626]",
  run: "text-[#71717A]",
  stat: "text-[#15803D]",
  error: "text-[#DC2626]",
};

function fmtCost(usd: number | null): string {
  if (usd == null) return "";
  return ` · ≈$${usd.toFixed(3)}（估算）`;
}
</script>

<template>
  <div class="h-full flex flex-col bg-white text-[#27272A] font-mono text-[12px]">
    <!-- Top Subview Switcher & Contextual Filters -->
    <div class="min-h-10 py-1.5 flex flex-wrap items-center gap-2.5 px-4 border-b border-[#EBEBEF] bg-[#FAFAFB] text-[#71717A] shrink-0 font-sans">
      <div
        class="inline-flex items-center gap-0.5 p-0.5 rounded-lg bg-[#EFEFF2] text-[12px]"
        role="tablist"
        aria-label="控制台视图切换"
      >
        <button
          type="button"
          role="tab"
          :aria-selected="subView === 'sandbox'"
          class="px-2.5 py-0.5 rounded-md transition whitespace-nowrap"
          :class="
            subView === 'sandbox'
              ? 'bg-white text-[#171717] font-medium shadow-xs'
              : 'text-[#52525B] hover:text-[#171717]'
          "
          @click="subView = 'sandbox'"
        >
          沙箱控制台
        </button>
        <button
          type="button"
          role="tab"
          :aria-selected="subView === 'agent'"
          class="px-2.5 py-0.5 rounded-md transition whitespace-nowrap"
          :class="
            subView === 'agent'
              ? 'bg-white text-[#171717] font-medium shadow-xs'
              : 'text-[#52525B] hover:text-[#171717]'
          "
          @click="subView = 'agent'"
        >
          Agent 运行日志
        </button>
      </div>

      <!-- Sandbox console controls -->
      <template v-if="subView === 'sandbox'">
        <span class="text-[11px] font-mono tabular-nums whitespace-nowrap">
          {{ filteredSandboxLogs.length }} / {{ sandboxLogs.length }} 行
        </span>

        <div
          class="inline-flex items-center gap-0.5 p-0.5 rounded-lg bg-[#EFEFF2] text-[11.5px]"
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

        <div v-if="(sandboxStatus?.quick_commands?.length ?? 0) > 0" class="hidden xl:flex items-center gap-1.5">
          <button
            v-for="qc in sandboxStatus?.quick_commands"
            :key="qc.command"
            type="button"
            :disabled="sandboxExecBusy"
            :title="qc.command"
            class="h-6 px-2 rounded-md border border-[#E4E4E7] bg-white text-[11.5px] text-[#3F3F46] hover:text-[#171717] hover:bg-[#F4F4F5] disabled:opacity-50 transition whitespace-nowrap"
            @click="submitCommand(qc.command)"
          >
            {{ qc.label }}
          </button>
        </div>

        <button
          v-if="sandboxLogs.length > 0"
          type="button"
          class="ml-auto text-[11.5px] text-[#71717A] hover:text-[#171717] transition whitespace-nowrap"
          @click="emit('clearSandboxLogs')"
        >
          清空日志
        </button>
      </template>

      <!-- Agent event log controls -->
      <template v-else>
        <span class="text-[11px] font-mono tabular-nums whitespace-nowrap">
          {{ filteredEvents.length }} / {{ agui.terminalEvents.length }} 条
        </span>

        <div class="inline-flex items-center gap-0.5 p-0.5 rounded-lg bg-[#EFEFF2] text-[11.5px]" role="tablist" aria-label="日志类型筛选">
          <button
            v-for="tab in FILTER_TABS"
            :key="tab.key"
            type="button"
            role="tab"
            :aria-selected="kindFilter === tab.key"
            class="px-2 py-0.5 rounded-md transition whitespace-nowrap"
            :class="
              kindFilter === tab.key
                ? 'bg-white text-[#171717] font-medium shadow-xs'
                : 'text-[#71717A] hover:text-[#171717]'
            "
            @click="kindFilter = tab.key"
          >
            {{ tab.label }}
          </button>
        </div>

        <select
          v-if="availableAgents.length > 0"
          v-model="agentFilter"
          aria-label="按智能体筛选日志"
          class="h-6 rounded-lg border border-[#E6E6EA] bg-white px-2 text-[11.5px] text-[#27272A] focus:outline-none"
        >
          <option value="">全部智能体</option>
          <option v-for="ag in availableAgents" :key="ag" :value="ag">{{ ag }}</option>
        </select>

        <span v-if="agui.turnStats" class="ml-auto text-[11px] font-mono text-[#15803D] tabular-nums whitespace-nowrap">
          本轮 {{ agui.turnStats.durationMs != null ? (agui.turnStats.durationMs / 1000).toFixed(1) + "s" : "" }}<template v-if="agui.turnStats.tokens != null"> · ≈{{ agui.turnStats.tokens.toLocaleString() }} tokens</template>{{ fmtCost(agui.turnStats.costUsd) }}
        </span>
      </template>
    </div>

    <!-- Sandbox Console View -->
    <template v-if="subView === 'sandbox'">
      <div
        ref="sandboxListEl"
        class="flex-1 overflow-y-auto px-4 py-3 space-y-1.5"
        @scroll="onSandboxScroll"
      >
        <div
          v-if="sandboxLogs.length === 0"
          class="font-sans flex flex-col items-center justify-center py-12 text-center gap-3"
        >
          <p class="text-[13px] text-[#52525B] max-w-[420px] leading-relaxed">
            按需启动独立执行沙箱，可在隔离环境中运行项目构建、独立预览服务或终端命令；空闲超时或手动停止后将自动回收实例并保留工作区文件。
          </p>
          <div class="flex items-center gap-2">
            <button
              v-if="sandboxStatus?.status !== 'running'"
              type="button"
              :disabled="sandboxActionBusy !== null"
              class="px-3.5 py-1.5 rounded-lg bg-[#171717] text-white text-[12.5px] font-medium hover:bg-[#27272A] disabled:opacity-50 transition"
              @click="emit('startSandbox')"
            >
              {{ sandboxActionBusy === "start" ? "正在启动…" : "启动独立沙箱" }}
            </button>
            <button
              type="button"
              :disabled="sandboxExecBusy"
              class="px-3 py-1.5 rounded-lg border border-[#E4E4E7] bg-white text-[#27272A] text-[12.5px] hover:bg-[#F4F4F5] disabled:opacity-50 transition"
              @click="submitCommand('ls -la')"
            >
              运行 ls -la
            </button>
          </div>
        </div>

        <p
          v-else-if="filteredSandboxLogs.length === 0"
          class="font-sans text-[#8E8E93] pt-8 text-center text-[13px]"
        >
          当前筛选条件下没有沙箱日志
        </p>

        <div
          v-for="entry in filteredSandboxLogs"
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
        v-if="!sandboxAutoScroll"
        type="button"
        class="m-2 px-3 py-1.5 rounded-lg bg-[#171717] text-white font-sans text-[12px] self-center hover:bg-[#27272A] transition"
        @click="sandboxAutoScroll = true; sandboxListEl?.scrollTo({ top: sandboxListEl.scrollHeight })"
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
          placeholder="输入命令在隔离沙箱中执行（如 ls -la、node -v、npm run build，按 ↑↓ 翻历史）"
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
    </template>

    <!-- Agent Event Log View (Preserved) -->
    <template v-else>
      <div
        ref="listEl"
        class="flex-1 overflow-y-auto px-4 py-3 space-y-2"
        @scroll="onScroll"
      >
        <p v-if="agui.terminalEvents.length === 0" class="font-sans text-[#8E8E93] pt-8 text-center text-[13px]">
          还没有运行记录——在左侧发起第一轮对话
        </p>
        <p v-else-if="filteredEvents.length === 0" class="font-sans text-[#8E8E93] pt-8 text-center text-[13px]">
          当前筛选条件下没有匹配的日志记录
        </p>
        <div
          v-for="e in filteredEvents"
          :key="e.key"
          class="flex items-start gap-2.5 leading-5"
          :class="SOURCE_BADGE[e.kind] || ''"
        >
          <span class="text-[#A1A1AA] shrink-0 w-[62px] tabular-nums">{{ e.time }}</span>
          <AgentBadge v-if="e.agent" :agent="e.agent" :compact="true" />
          <span class="min-w-0 break-words">
            {{ e.label }}
            <span v-if="e.detail" class="text-[#71717A] before:content-['—'] before:mx-1">{{ e.detail }}</span>
          </span>
        </div>
      </div>

      <button
        v-if="!autoScroll"
        type="button"
        class="m-2 px-3 py-1.5 rounded-lg bg-[#171717] text-white font-sans text-[12px] self-center hover:bg-[#27272A] transition"
        @click="autoScroll = true"
      >
        ↓ 回到最新
      </button>
    </template>
  </div>
</template>
