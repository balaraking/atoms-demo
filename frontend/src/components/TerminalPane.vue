<script setup lang="ts">
import { nextTick, ref, watch } from "vue";

import AgentBadge from "./AgentBadge.vue";
import { useAguiStore } from "../stores/agui";

const agui = useAguiStore();
const listEl = ref<HTMLElement | null>(null);
const autoScroll = ref(true);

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
  tool: "text-neutral-700 dark:text-neutral-200",
  tool_result: "text-neutral-500",
  stage: "text-violet-600 dark:text-violet-400",
  cage: "text-red-600 dark:text-red-400",
  run: "text-neutral-500",
  stat: "text-emerald-700 dark:text-emerald-400",
  error: "text-red-600 dark:text-red-400",
};

function fmtCost(usd: number | null): string {
  if (usd == null) return "";
  return ` · ≈$${usd.toFixed(3)}（估算）`;
}
</script>

<template>
  <div class="h-full flex flex-col bg-neutral-950 text-neutral-200 font-mono text-xs">
    <div class="flex items-center gap-3 px-3 py-2 border-b border-neutral-800 text-neutral-400 shrink-0">
      <span class="font-semibold text-neutral-300">Agent 运行日志</span>
      <span class="text-[11px]">{{ agui.terminalEvents.length }} 条</span>
      <span v-if="agui.turnStats" class="ml-auto text-[11px] text-emerald-400/80">
        本轮 {{ agui.turnStats.durationMs != null ? (agui.turnStats.durationMs / 1000).toFixed(1) + "s" : "" }}<template v-if="agui.turnStats.tokens != null"> · ≈{{ agui.turnStats.tokens.toLocaleString() }} tokens</template>{{ fmtCost(agui.turnStats.costUsd) }}
      </span>
    </div>

    <div
      ref="listEl"
      class="flex-1 overflow-y-auto px-3 py-2 space-y-1.5"
      @scroll="onScroll"
    >
      <p v-if="agui.terminalEvents.length === 0" class="text-neutral-500 pt-4 text-center">
        还没有运行记录——在左侧发起第一轮对话
      </p>
      <div
        v-for="e in agui.terminalEvents"
        :key="e.key"
        class="flex items-start gap-2 leading-5"
        :class="SOURCE_BADGE[e.kind] || ''"
      >
        <span class="text-neutral-600 shrink-0 w-[58px]">{{ e.time }}</span>
        <AgentBadge v-if="e.agent" :agent="e.agent" />
        <span class="min-w-0 break-words">
          {{ e.label }}
          <span v-if="e.detail" class="text-neutral-500 before:content-['—'] before:mx-1">{{ e.detail }}</span>
        </span>
      </div>
    </div>

    <button
      v-if="!autoScroll"
      class="m-2 px-3 py-1 rounded-md bg-neutral-800 text-neutral-300 text-[11px] self-center hover:bg-neutral-700"
      @click="autoScroll = true"
    >
      ↓ 回到最新
    </button>
  </div>
</template>
