<script setup lang="ts">
import { computed, ref } from "vue";

import type { FormattedStep } from "../chatTimeline";

const props = defineProps<{
  steps: FormattedStep[];
}>();

const expanded = ref(false);

const hasMultiple = computed(() => props.steps.length > 1);

/** 折叠态优先展示最新一条正在执行或报错的步骤，否则展示组内第一步 */
const primaryStep = computed<FormattedStep>(() => {
  const running = [...props.steps].reverse().find((s) => s.status === "running");
  if (running) return running;
  const errored = [...props.steps].reverse().find((s) => s.isError);
  if (errored) return errored;
  return props.steps[0];
});

const visibleSteps = computed<FormattedStep[]>(() =>
  expanded.value ? props.steps : [primaryStep.value],
);

const hasRunning = computed(() => visibleSteps.value.some((s) => s.status === "running"));

const extraCount = computed(() => Math.max(0, props.steps.length - 1));
</script>

<template>
  <div
    class="relative rounded-xl border overflow-hidden transition-colors"
    :class="
      visibleSteps.some((s) => s.isError)
        ? 'bg-[#FEF2F2]/90 border-[#FECACA]'
        : hasRunning
          ? 'bg-[#EFF6FF]/75 border-[#BFDBFE] shadow-[0_1px_6px_rgba(37,99,235,0.08)]'
          : 'bg-[#F3F3F5]/90 border-[#E6E6EA]'
    "
  >
    <!-- Running top indeterminate progress line -->
    <div
      v-if="hasRunning"
      class="absolute inset-x-0 top-0 h-[2px] bg-[#DBEAFE] overflow-hidden pointer-events-none"
      aria-hidden="true"
    >
      <div class="h-full bg-[#3B82F6] rounded-full atoms-indeterminate"></div>
    </div>

    <div class="divide-y divide-[#E6E6EA]/75">
      <div
        v-for="(step, idx) in visibleSteps"
        :key="step.key"
        class="px-3 py-2 text-[12px] flex flex-col gap-1"
        :class="
          step.isError
            ? 'bg-[#FEF2F2] text-[#B91C1C]'
            : step.status === 'running'
              ? 'text-[#1E3A8A]'
              : 'text-[#3F3F46]'
        "
      >
        <div class="flex items-center justify-between gap-2 min-w-0">
          <div class="flex items-center gap-2 min-w-0">
            <!-- Running spinner or icon -->
            <span
              v-if="step.status === 'running'"
              class="w-3.5 h-3.5 rounded-full border-[1.75px] border-[#93C5FD] border-t-[#2563EB] animate-spin shrink-0"
              aria-hidden="true"
            ></span>

            <!-- Alert / Cage icon -->
            <svg
              v-else-if="step.icon === 'alert' || step.isError"
              class="w-3.5 h-3.5 text-[#DC2626] shrink-0"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="1.9"
              aria-hidden="true"
            >
              <circle cx="12" cy="12" r="9" />
              <path stroke-linecap="round" d="M12 8v4.5M12 16h.01" />
            </svg>

            <!-- Write file icon -->
            <svg
              v-else-if="step.icon === 'write'"
              class="w-3.5 h-3.5 text-[#71717A] shrink-0"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="1.8"
              aria-hidden="true"
            >
              <path stroke-linecap="round" stroke-linejoin="round" d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z" />
              <polyline points="14 2 14 8 20 8" />
              <path stroke-linecap="round" d="M12 11v6M9 14h6" />
            </svg>

            <!-- Edit file icon -->
            <svg
              v-else-if="step.icon === 'edit'"
              class="w-3.5 h-3.5 text-[#71717A] shrink-0"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="1.8"
              aria-hidden="true"
            >
              <path stroke-linecap="round" stroke-linejoin="round" d="M12 20h9" />
              <path stroke-linecap="round" stroke-linejoin="round" d="M16.5 3.5a2.12 2.12 0 113 3L7 19l-4 1 1-4L16.5 3.5z" />
            </svg>

            <!-- Search / Glob / Grep icon -->
            <svg
              v-else-if="step.icon === 'search'"
              class="w-3.5 h-3.5 text-[#71717A] shrink-0"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="1.8"
              aria-hidden="true"
            >
              <circle cx="11" cy="11" r="7" />
              <path stroke-linecap="round" d="M20 20l-3.5-3.5" />
            </svg>

            <!-- Agent / Subagent icon -->
            <svg
              v-else-if="step.icon === 'agent'"
              class="w-3.5 h-3.5 text-[#2563EB] shrink-0"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="1.8"
              aria-hidden="true"
            >
              <circle cx="12" cy="8" r="3.5" />
              <path stroke-linecap="round" stroke-linejoin="round" d="M5.5 19.5a6.5 6.5 0 0113 0" />
            </svg>

            <!-- Read / generic file icon -->
            <svg
              v-else
              class="w-3.5 h-3.5 text-[#71717A] shrink-0"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="1.8"
              aria-hidden="true"
            >
              <path stroke-linecap="round" stroke-linejoin="round" d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z" />
              <polyline points="14 2 14 8 20 8" />
            </svg>

            <span
              class="font-medium shrink-0"
              :class="step.status === 'running' ? 'text-[#1D4ED8]' : ''"
            >
              {{ step.status === "running" ? step.activeAction : step.action }}
            </span>
            <span
              v-if="step.target"
              class="font-mono text-[11.5px] truncate"
              :class="
                step.isError
                  ? 'text-[#B91C1C]/85'
                  : step.status === 'running'
                    ? 'text-[#2563EB]/85'
                    : 'text-[#71717A]'
              "
              :title="step.target"
            >
              {{ step.target }}
            </span>
          </div>

          <div class="flex items-center gap-2 shrink-0">
            <span
              v-if="step.status === 'running'"
              class="atoms-pulse-dots inline-flex items-center gap-0.5 px-1"
              aria-label="执行中"
            >
              <span></span>
              <span></span>
              <span></span>
            </span>

            <span
              v-if="step.isError"
              class="text-[11px] font-medium px-1.5 py-0.5 rounded bg-[#FEE2E2] text-[#B91C1C]"
            >
              失败
            </span>

            <button
              v-if="hasMultiple && idx === 0"
              type="button"
              :aria-expanded="expanded"
              class="inline-flex items-center gap-1 rounded-lg bg-white/90 hover:bg-white border border-[#E4E4E7] px-2 py-0.5 text-[11px] font-medium text-[#52525B] hover:text-[#171717] transition whitespace-nowrap"
              @click="expanded = !expanded"
            >
              <span>{{ expanded ? "收起" : `显示 ${extraCount} 个更多` }}</span>
              <svg
                class="w-3 h-3 text-[#71717A] transition-transform"
                :class="expanded ? 'rotate-180' : ''"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                aria-hidden="true"
              >
                <path stroke-linecap="round" stroke-linejoin="round" d="M6 9l6 6 6-6" />
              </svg>
            </button>
          </div>
        </div>

        <p
          v-if="step.isError && step.error"
          class="pl-5.5 text-[11px] text-[#B91C1C]/90 leading-snug break-words"
        >
          {{ step.error }}
        </p>
      </div>
    </div>
  </div>
</template>
