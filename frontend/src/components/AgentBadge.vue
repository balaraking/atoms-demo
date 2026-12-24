<script setup lang="ts">
const props = defineProps<{ agent: string }>();

const STYLES: Record<string, { label: string; cls: string }> = {
  mike: { label: "Mike", cls: "bg-violet-100 text-violet-700 dark:bg-violet-900/50 dark:text-violet-300" },
  emma: { label: "Emma", cls: "bg-amber-100 text-amber-700 dark:bg-amber-900/50 dark:text-amber-300" },
  bob: { label: "Bob", cls: "bg-sky-100 text-sky-700 dark:bg-sky-900/50 dark:text-sky-300" },
  alex: { label: "Alex", cls: "bg-emerald-100 text-emerald-700 dark:bg-emerald-900/50 dark:text-emerald-300" },
};

const style = () => STYLES[props.agent] || STYLES.mike;
</script>

<template>
  <span class="inline-flex items-center gap-1 text-[11px] font-medium px-2 py-0.5 rounded-full shrink-0" :class="style().cls">
    <span class="w-1.5 h-1.5 rounded-full bg-current opacity-70"></span>
    {{ style().label }}
  </span>
</template>
