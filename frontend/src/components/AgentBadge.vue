<script setup lang="ts">
import { computed } from "vue";

import { getAgentProfile } from "../data/agents";

const props = defineProps<{
  agent: string;
  compact?: boolean;
  time?: string;
}>();

const profile = computed(() => getAgentProfile(props.agent));
</script>

<template>
  <span v-if="compact" class="inline-flex items-center gap-1.5 text-[12px] font-medium text-[#52525B] shrink-0">
    <span
      class="w-4 h-4 rounded-full inline-flex items-center justify-center text-[10px] font-bold"
      :class="profile.avatarBg"
    >
      {{ profile.name[0] }}
    </span>
    <span>{{ profile.name }}</span>
  </span>

  <div v-else class="inline-flex items-center gap-2 select-none">
    <span
      class="w-6 h-6 rounded-full inline-flex items-center justify-center text-[11px] font-bold ring-1 shrink-0"
      :class="[profile.avatarBg, profile.ring]"
      aria-hidden="true"
    >
      {{ profile.name[0] }}
    </span>
    <span class="text-[13px] font-medium text-[#27272A]">{{ profile.name }}</span>
    <span class="h-3 w-px bg-[#D4D4D8]" aria-hidden="true"></span>
    <span class="text-[12px] text-[#71717A]">{{ profile.role }}</span>
    <span v-if="time" class="text-[12px] text-[#A1A1AA] tabular-nums ml-0.5">{{ time }}</span>
  </div>
</template>
