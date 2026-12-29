<script setup lang="ts">
import { computed, ref } from "vue";

import { getAgentProfile } from "../data/agents";
import ShimmerImage from "./ShimmerImage.vue";

interface AvatarItem {
  id: string;
  src: string;
  name: string;
  role: string;
  ringColor: string;
  roleColor: string;
}

const AVATAR_SPECS: ReadonlyArray<{
  id: string;
  ringColor: string;
  roleColor: string;
}> = [
  { id: "mike", ringColor: "#FF9F43", roleColor: "#FFD1A1" },
  { id: "adrian", ringColor: "#FACC15", roleColor: "#FEF08A" },
  { id: "sarah", ringColor: "#D6AE83", roleColor: "#FDE6CC" },
  { id: "emma", ringColor: "#FF6EA4", roleColor: "#F0C4FF" },
  { id: "bob", ringColor: "#94A3B8", roleColor: "#E2E8F0" },
  { id: "alex", ringColor: "#38BDF8", roleColor: "#BAE6FD" },
  { id: "david", ringColor: "#4ADE80", roleColor: "#BBF7D0" },
  { id: "iris", ringColor: "#A78BFA", roleColor: "#E9D5FF" },
];

const items: AvatarItem[] = AVATAR_SPECS.map((spec) => {
  const profile = getAgentProfile(spec.id);
  return {
    id: spec.id,
    src: profile.avatar,
    name: profile.name,
    role: profile.role,
    ringColor: spec.ringColor,
    roleColor: spec.roleColor,
  };
});

const rowRef = ref<HTMLDivElement | null>(null);
const buttonRefs = ref<(HTMLButtonElement | null)[]>([]);
const activeIndex = ref<number | null>(null);
const tooltipLeftPx = ref<number | null>(null);

const activeItem = computed(() =>
  activeIndex.value === null ? null : (items[activeIndex.value] ?? null),
);

function setButtonRef(el: unknown, idx: number) {
  buttonRefs.value[idx] = el instanceof HTMLButtonElement ? el : null;
}

function activate(idx: number) {
  activeIndex.value = idx;
  const rowEl = rowRef.value;
  const btnEl = buttonRefs.value[idx];
  if (rowEl && btnEl) {
    const center = btnEl.offsetLeft + btnEl.offsetWidth / 2;
    const min = Math.min(72, rowEl.offsetWidth / 2);
    const max = Math.max(rowEl.offsetWidth - 72, rowEl.offsetWidth / 2);
    tooltipLeftPx.value = Math.min(Math.max(center, min), max);
  }
}

function deactivate(idx: number) {
  if (activeIndex.value === idx) {
    activeIndex.value = null;
  }
}

const tooltipStyle = computed(() => {
  if (tooltipLeftPx.value === null) {
    return { left: "50%" };
  }
  return { left: `${tooltipLeftPx.value}px` };
});
</script>

<template>
  <div
    ref="rowRef"
    class="relative inline-flex items-center justify-center select-none"
    role="group"
    aria-label="Atoms 智能体团队成员"
  >
    <!-- Floating Role Tooltip (remains steady while avatar hops below) -->
    <Transition
      enter-active-class="transition duration-200 ease-out"
      enter-from-class="opacity-0 translate-y-1.5 scale-95"
      enter-to-class="opacity-100 translate-y-0 scale-100"
      leave-active-class="transition duration-150 ease-in"
      leave-from-class="opacity-100 translate-y-0 scale-100"
      leave-to-class="opacity-0 translate-y-1 scale-95"
    >
      <div
        v-if="activeItem"
        class="pointer-events-none absolute bottom-full mb-7 sm:mb-8 -translate-x-1/2 z-30 whitespace-nowrap rounded-full bg-[#5D5D60]/95 backdrop-blur-xs px-4 sm:px-5 py-1.5 sm:py-2 text-[13.5px] sm:text-[15px] font-medium text-white shadow-[0_8px_24px_rgba(0,0,0,0.14)] tracking-[0.01em]"
        :style="tooltipStyle"
        role="tooltip"
      >
        <span>{{ activeItem.name }}是一个 </span>
        <span :style="{ color: activeItem.roleColor }">{{ activeItem.role }}</span>
      </div>
    </Transition>

    <!-- Overlapping Circular Avatars -->
    <div class="inline-flex items-center -space-x-2.5 sm:-space-x-3">
      <button
        v-for="(item, idx) in items"
        :key="item.id"
        :ref="(el) => setButtonRef(el, idx)"
        type="button"
        :aria-label="`${item.name}是一个${item.role}`"
        class="relative h-[46px] w-[46px] sm:h-[58px] sm:w-[58px] rounded-full p-0 border-0 bg-transparent cursor-pointer focus:outline-none focus-visible:outline-none transition-transform duration-200 ease-out will-change-transform"
        :class="
          activeIndex === idx
            ? 'z-20 atoms-avatar-hop -translate-y-1 scale-[1.16]'
            : 'z-0'
        "
        :style="
          activeIndex === idx
            ? {
                boxShadow: `0 0 0 3px ${item.ringColor}, 0 10px 24px -6px rgba(0, 0, 0, 0.2)`,
              }
            : undefined
        "
        @mouseenter="activate(idx)"
        @mouseleave="deactivate(idx)"
        @focus="activate(idx)"
        @blur="deactivate(idx)"
      >
        <ShimmerImage
          :src="item.src"
          :alt="`${item.name}（${item.role}）`"
          loading="eager"
          :draggable="false"
          wrapper-class="h-full w-full rounded-full border-2 border-white bg-white overflow-hidden shadow-[0_2px_8px_rgba(0,0,0,0.06)]"
          img-class="h-full w-full object-cover select-none pointer-events-none"
        />
      </button>
    </div>
  </div>
</template>
