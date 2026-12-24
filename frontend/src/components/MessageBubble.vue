<script setup lang="ts">
import AgentBadge from "./AgentBadge.vue";

defineProps<{
  role: "user" | "assistant";
  agent?: string;
  text: string;
  streaming?: boolean;
}>();
</script>

<template>
  <div class="flex flex-col gap-1" :class="role === 'user' ? 'items-end' : 'items-start'">
    <div v-if="role === 'assistant'" class="flex items-center gap-2">
      <AgentBadge :agent="agent || 'mike'" />
    </div>
    <div
      class="rounded-2xl px-4 py-2.5 text-sm leading-relaxed max-w-[92%] whitespace-pre-wrap break-words"
      :class="
        role === 'user'
          ? 'bg-gradient-to-r from-violet-600 to-sky-500 text-white rounded-br-md'
          : 'bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded-bl-md'
      "
    >
      {{ text }}<span v-if="streaming" class="inline-block w-1.5 h-4 align-text-bottom bg-violet-500 animate-pulse ml-0.5"></span>
    </div>
  </div>
</template>
