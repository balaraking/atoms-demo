<script setup lang="ts">
import { computed, ref } from "vue";

import { summarizeReasoningLine } from "../chatTimeline";
import type { ReasoningBlock } from "../stores/agui";

const props = defineProps<{
  block: ReasoningBlock;
  durationSec: string | null;
  active: boolean;
}>();

const expanded = ref(false);

const previewLine = computed(() => summarizeReasoningLine(props.block.text));
const hasContent = computed(() => props.block.text.trim().length > 0);
const label = computed(() => {
  if (props.active) return "思考中";
  return props.durationSec ? `已思考 ${props.durationSec}` : "已思考";
});
</script>

<template>
  <div class="min-w-0">
    <button
      type="button"
      class="group inline-flex max-w-full items-center gap-1.5 text-left text-[12.5px] leading-snug transition select-none"
      :class="hasContent ? 'cursor-pointer hover:text-[#3F3F46]' : 'cursor-default'"
      :aria-expanded="hasContent ? expanded : undefined"
      @click="hasContent && (expanded = !expanded)"
    >
      <span
        class="shrink-0 font-medium"
        :class="active ? 'text-[#52525B]' : 'text-[#71717A] group-hover:text-[#3F3F46]'"
      >
        {{ label }}
      </span>

      <svg
        v-if="hasContent"
        class="w-3.5 h-3.5 text-[#A1A1AA] group-hover:text-[#52525B] transition-transform shrink-0"
        :class="expanded ? 'rotate-180' : ''"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="2"
        aria-hidden="true"
      >
        <path stroke-linecap="round" stroke-linejoin="round" d="M6 9l6 6 6-6" />
      </svg>

      <span
        v-if="active && !expanded && previewLine"
        class="text-[12px] text-[#A1A1AA] truncate min-w-0"
      >
        {{ previewLine }}
      </span>
    </button>

    <div
      v-if="expanded && hasContent"
      class="mt-1.5 pl-3 border-l border-[#E4E4E7] text-[12px] leading-[1.65] text-[#71717A] whitespace-pre-wrap break-words overflow-x-hidden max-h-56 overflow-y-auto"
    >
      {{ block.text }}
    </div>
  </div>
</template>
