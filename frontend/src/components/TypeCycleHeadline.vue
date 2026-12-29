<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";

const props = withDefaults(
  defineProps<{
    segments: readonly string[];
    holdMs?: number;
    hideStepMs?: number;
    pauseMs?: number;
    showStepMs?: number;
  }>(),
  {
    holdMs: 2600,
    hideStepMs: 105,
    pauseMs: 550,
    showStepMs: 115,
  },
);

const segmentChars = computed(() => {
  let cursor = 0;
  return props.segments.map((seg) => {
    const chars = Array.from(seg).map((char) => ({
      char,
      index: cursor++,
    }));
    return chars;
  });
});

const totalChars = computed(() =>
  segmentChars.value.reduce((sum, seg) => sum + seg.length, 0),
);

const fullText = computed(() => props.segments.join(""));
const visibleCount = ref(totalChars.value);

let timer: ReturnType<typeof setTimeout> | null = null;
let stopped = false;

function clearTimer() {
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
}

function schedule(delay: number, fn: () => void) {
  clearTimer();
  if (stopped) return;
  timer = setTimeout(fn, delay);
}

function runHide() {
  if (visibleCount.value <= 0) {
    schedule(props.pauseMs, runShow);
    return;
  }
  visibleCount.value -= 1;
  schedule(props.hideStepMs, runHide);
}

function runShow() {
  if (visibleCount.value >= totalChars.value) {
    schedule(props.holdMs, runHide);
    return;
  }
  visibleCount.value += 1;
  schedule(props.showStepMs, runShow);
}

onMounted(() => {
  const prefersReduced =
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (prefersReduced || totalChars.value === 0) return;
  visibleCount.value = totalChars.value;
  schedule(props.holdMs, runHide);
});

onBeforeUnmount(() => {
  stopped = true;
  clearTimer();
});
</script>

<template>
  <h1
    :aria-label="fullText"
    class="text-[24px] sm:text-[36px] font-semibold tracking-[-0.025em] text-[#171717] text-center leading-[1.3] mb-7"
    style="text-wrap: balance"
  >
    <span
      v-for="(chars, sIdx) in segmentChars"
      :key="sIdx"
      class="inline-block"
      aria-hidden="true"
    >
      <span
        v-for="item in chars"
        :key="item.index"
        class="inline-block transition-[opacity,transform,filter] duration-[280ms] ease-out will-change-[opacity,transform]"
        :class="
          item.index < visibleCount
            ? 'opacity-100 translate-y-0 blur-0'
            : 'opacity-0 -translate-y-1.5 blur-[2px]'
        "
      >
        {{ item.char }}
      </span>
    </span>
  </h1>
</template>
