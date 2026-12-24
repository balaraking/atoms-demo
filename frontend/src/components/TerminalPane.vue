<script setup lang="ts">
import { nextTick, ref, watch } from "vue";

import { useAguiStore } from "../stores/agui";
import AgentBadge from "./AgentBadge.vue";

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
    <div class="h-10 flex items-center gap-3 px-4 border-b border-[#EBEBEF] bg-[#FAFAFB] text-[#71717A] shrink-0">
      <span class="font-sans font-semibold text-[13px] text-[#171717]">Agent 运行日志</span>
      <span class="text-[11px] tabular-nums">{{ agui.terminalEvents.length }} 条</span>
      <span v-if="agui.turnStats" class="ml-auto text-[11px] text-[#15803D] tabular-nums">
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
      <div
        v-for="e in agui.terminalEvents"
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
