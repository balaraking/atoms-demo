<script setup lang="ts">
import { nextTick, ref, watch } from "vue";

import type { AgentProfile } from "../data/agents";
import ShimmerImage from "./ShimmerImage.vue";

const props = defineProps<{
  agents: AgentProfile[];
  activeIndex: number;
}>();

const emit = defineEmits<{
  select: [agent: AgentProfile];
  hover: [index: number];
}>();

const listEl = ref<HTMLElement | null>(null);

watch(
  () => props.activeIndex,
  async (idx) => {
    await nextTick();
    listEl.value?.querySelector<HTMLElement>(`[data-mention-idx="${idx}"]`)?.scrollIntoView({
      block: "nearest",
    });
  },
);
</script>

<template>
  <div
    ref="listEl"
    role="listbox"
    aria-label="选择团队成员"
    class="rounded-2xl bg-white border border-[#E6E6EA] shadow-[0_12px_36px_rgba(0,0,0,0.10)] p-1.5 max-h-[300px] overflow-y-auto"
  >
    <div class="px-2.5 py-1.5 text-[11px] font-medium text-[#8E8E93] flex items-center justify-between">
      <span>选择团队成员</span>
      <span>↑↓ 选择 · Enter 确认</span>
    </div>

    <div v-if="agents.length === 0" class="px-3 py-4 text-center text-[12px] text-[#8E8E93]">
      没有匹配的团队成员
    </div>

    <button
      v-for="(agent, idx) in agents"
      :key="agent.id"
      type="button"
      role="option"
      :data-mention-idx="idx"
      :aria-selected="idx === activeIndex"
      class="w-full text-left px-2.5 py-2 rounded-xl flex items-start gap-2.5 transition"
      :class="idx === activeIndex ? 'bg-[#F4F4F5]' : 'hover:bg-[#FAFAFA]'"
      @mouseenter="emit('hover', idx)"
      @mousedown.prevent="emit('select', agent)"
    >
      <ShimmerImage
        :src="agent.avatar"
        :alt="agent.name"
        :draggable="false"
        :wrapper-class="`w-7 h-7 rounded-full overflow-hidden ring-1 ${agent.ring} shrink-0 mt-0.5 bg-white shadow-[0_1px_4px_rgba(0,0,0,0.08)]`"
        img-class="w-full h-full object-cover select-none"
      />
      <div class="min-w-0 flex-1">
        <div class="flex items-center gap-1.5">
          <span class="text-[13px] font-semibold text-[#171717]">{{ agent.name }}</span>
          <span class="text-[11px] text-[#71717A] font-mono">@{{ agent.id }}</span>
          <span class="h-2.5 w-px bg-[#E4E4E7]" aria-hidden="true"></span>
          <span class="text-[12px] text-[#52525B]">{{ agent.role }}</span>
        </div>
        <p class="text-[11.5px] text-[#71717A] leading-snug mt-0.5 line-clamp-1">
          {{ agent.summary }}
        </p>
      </div>
    </button>
  </div>
</template>
