<script setup lang="ts">
import { computed } from "vue";

import { getAgentProfile } from "../data/agents";
import ShimmerImage from "./ShimmerImage.vue";

const props = defineProps<{
  agent: string;
  compact?: boolean;
  time?: string;
}>();

const profile = computed(() => getAgentProfile(props.agent));
</script>

<template>
  <span v-if="compact" class="inline-flex items-center gap-1.5 text-[12px] font-medium text-[#52525B] shrink-0">
    <ShimmerImage
      :src="profile.avatar"
      :alt="profile.name"
      :draggable="false"
      wrapper-class="w-[18px] h-[18px] rounded-full overflow-hidden ring-1 ring-white shadow-[0_1px_2px_rgba(0,0,0,0.08)] shrink-0 bg-white"
      img-class="w-full h-full object-cover select-none"
    />
    <span>{{ profile.name }}</span>
  </span>

  <div v-else class="inline-flex items-center gap-2 select-none">
    <ShimmerImage
      :src="profile.avatar"
      :alt="`${profile.name}（${profile.role}）`"
      :draggable="false"
      :wrapper-class="`w-7 h-7 rounded-full overflow-hidden ring-1 ${profile.ring} shadow-[0_2px_6px_rgba(0,0,0,0.08)] shrink-0 bg-white transition-transform duration-150 ease-out hover:scale-110`"
      img-class="w-full h-full object-cover select-none"
    />
    <span class="text-[13px] font-medium text-[#27272A]">{{ profile.name }}</span>
    <span class="h-3 w-px bg-[#D4D4D8]" aria-hidden="true"></span>
    <span class="text-[12px] text-[#71717A]">{{ profile.role }}</span>
    <span v-if="time" class="text-[12px] text-[#A1A1AA] tabular-nums ml-0.5">{{ time }}</span>
  </div>
</template>
