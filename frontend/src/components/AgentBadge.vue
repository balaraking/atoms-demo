<script setup lang="ts">
const props = defineProps<{
  agent: string;
  compact?: boolean;
}>();

const STYLES: Record<string, { label: string; role: string; avatarBg: string; ring: string }> = {
  alex: {
    label: "Alex",
    role: "工程师",
    avatarBg: "bg-[#DBEAFE] text-[#1D4ED8]",
    ring: "ring-[#BFDBFE]",
  },
  mike: {
    label: "Mike",
    role: "团队主管",
    avatarBg: "bg-[#EDE9FE] text-[#6D28D9]",
    ring: "ring-[#DDD6FE]",
  },
  emma: {
    label: "Emma",
    role: "产品经理",
    avatarBg: "bg-[#FEF3C7] text-[#B45309]",
    ring: "ring-[#FDE68A]",
  },
  bob: {
    label: "Bob",
    role: "架构师",
    avatarBg: "bg-[#DCFCE7] text-[#15803D]",
    ring: "ring-[#BBF7D0]",
  },
};

const style = () => STYLES[props.agent?.toLowerCase()] || STYLES.alex;
</script>

<template>
  <span v-if="compact" class="inline-flex items-center gap-1.5 text-[12px] font-medium text-[#52525B] shrink-0">
    <span
      class="w-4 h-4 rounded-full inline-flex items-center justify-center text-[10px] font-bold"
      :class="style().avatarBg"
    >
      {{ style().label[0] }}
    </span>
    <span>{{ style().label }}</span>
  </span>

  <div v-else class="inline-flex items-center gap-2 select-none">
    <span
      class="w-6 h-6 rounded-full inline-flex items-center justify-center text-[11px] font-bold ring-1 shrink-0"
      :class="[style().avatarBg, style().ring]"
      aria-hidden="true"
    >
      {{ style().label[0] }}
    </span>
    <span class="text-[13px] font-medium text-[#27272A]">{{ style().label }}</span>
    <span class="h-3 w-px bg-[#D4D4D8]" aria-hidden="true"></span>
    <span class="text-[12px] text-[#71717A]">{{ style().role }}</span>
  </div>
</template>
