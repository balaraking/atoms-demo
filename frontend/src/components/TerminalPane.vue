<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";

import { useAguiStore, type TerminalEvent } from "../stores/agui";
import AgentBadge from "./AgentBadge.vue";

type EventFilter = "all" | "tool" | "error" | "cage";

const agui = useAguiStore();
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
    <div class="min-h-10 py-1.5 flex flex-wrap items-center gap-2.5 px-4 border-b border-[#EBEBEF] bg-[#FAFAFB] text-[#71717A] shrink-0">
      <span class="font-sans font-semibold text-[13px] text-[#171717] whitespace-nowrap">Agent 运行日志</span>
      <span class="text-[11px] tabular-nums whitespace-nowrap">
        {{ filteredEvents.length }} / {{ agui.terminalEvents.length }} 条
      </span>

      <div class="inline-flex items-center gap-0.5 p-0.5 rounded-lg bg-[#EFEFF2] font-sans text-[11.5px]" role="tablist" aria-label="日志类型筛选">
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
        class="h-6 rounded-lg border border-[#E6E6EA] bg-white px-2 font-sans text-[11.5px] text-[#27272A] focus:outline-none"
      >
        <option value="">全部智能体</option>
        <option v-for="ag in availableAgents" :key="ag" :value="ag">{{ ag }}</option>
      </select>

      <span v-if="agui.turnStats" class="ml-auto text-[11px] text-[#15803D] tabular-nums whitespace-nowrap">
        本轮 {{ agui.turnStats.durationMs != null ? (agui.turnStats.durationMs / 1000).toFixed(1) + "s" : "" }}<template v-if="agui.turnStats.tokens != null"> · ≈{{ agui.turnStats.tokens.toLocaleString() }} tokens</template>{{ fmtCost(agui.turnStats.costUsd) }}
      </span>
    </div>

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
  </div>
</template>
