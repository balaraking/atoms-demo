<script setup lang="ts">
import { computed, ref } from "vue";

import { renderMarkdown } from "../markdown";
import AgentBadge from "./AgentBadge.vue";

const props = defineProps<{
  role: "user" | "assistant";
  agent?: string;
  text: string;
  streaming?: boolean;
  /** 由外层轮次容器统一渲染角色头时设为 true，避免重复出现多个 Alex 头 */
  hideHeader?: boolean;
}>();

const copied = ref(false);

const renderedHtml = computed(() => (props.role === "assistant" ? renderMarkdown(props.text) : ""));

async function copyText() {
  try {
    await navigator.clipboard.writeText(props.text);
    copied.value = true;
    setTimeout(() => {
      copied.value = false;
    }, 1500);
  } catch {
    /* ignore */
  }
}
</script>

<template>
  <!-- User Message: right-aligned soft gray bubble (matching reference screenshot) -->
  <div v-if="role === 'user'" class="group flex flex-col items-end gap-1">
    <div
      class="rounded-[18px] rounded-br-[6px] bg-[#EBEBED] text-[#171717] px-4 py-2.5 text-[14px] leading-[1.6] max-w-[88%] whitespace-pre-wrap break-words"
    >
      {{ text }}
    </div>
    <div class="flex items-center gap-2 px-1 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition">
      <button
        type="button"
        aria-label="复制消息"
        class="inline-flex items-center gap-1 text-[11px] text-[#8E8E93] hover:text-[#171717] transition"
        @click="copyText"
      >
        <svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
          <rect x="9" y="9" width="11" height="11" rx="2" />
          <path d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1" />
        </svg>
        <span>{{ copied ? "已复制" : "复制" }}</span>
      </button>
    </div>
  </div>

  <!-- Assistant Message: clean left-aligned editorial Markdown prose -->
  <div v-else class="group flex flex-col items-start gap-2">
    <AgentBadge v-if="!hideHeader" :agent="agent || 'alex'" />

    <div class="w-full min-w-0" :class="hideHeader ? '' : 'pl-9'">
      <div class="atoms-md">
        <!-- renderMarkdown 先整体转义 HTML 再做受控子集替换 -->
        <div v-html="renderedHtml"></div>
        <span
          v-if="streaming"
          class="inline-block w-1.5 h-4 align-text-bottom bg-[#2563EB] animate-pulse mt-0.5 rounded-xs"
        ></span>
      </div>

      <slot name="after"></slot>

      <div class="mt-1.5 flex items-center gap-2 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition">
        <button
          type="button"
          aria-label="复制回复"
          class="inline-flex items-center gap-1 text-[11px] text-[#8E8E93] hover:text-[#171717] transition"
          @click="copyText"
        >
          <svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
            <rect x="9" y="9" width="11" height="11" rx="2" />
            <path d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1" />
          </svg>
          <span>{{ copied ? "已复制" : "复制" }}</span>
        </button>
      </div>
    </div>
  </div>
</template>
