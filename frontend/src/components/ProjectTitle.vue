<script setup lang="ts">
// 工作台顶栏的项目名，纯展示：返回首页由旁边的 HomeBrandButton 负责。
defineProps<{ title: string; loading: boolean; summarizing?: boolean }>();
</script>

<template>
  <div class="inline-flex items-center min-w-0 px-1.5 py-1 text-left">
    <span v-if="loading" class="inline-flex items-center gap-2 min-w-0">
      <span
        class="w-3.5 h-3.5 rounded-full border-[1.75px] border-[#D4D4D8] border-t-[#171717] animate-spin shrink-0"
        aria-hidden="true"
      ></span>
      <span class="h-3.5 w-24 rounded-md atoms-shimmer" aria-hidden="true"></span>
      <span class="sr-only">加载中…</span>
    </span>
    <span
      v-else-if="summarizing"
      data-testid="project-title-summarizing"
      class="inline-flex items-center gap-2 min-w-0"
      aria-live="polite"
    >
      <span
        class="w-2 h-2 rounded-full bg-[#6393F8] animate-pulse shrink-0"
        aria-hidden="true"
      ></span>
      <span class="text-[13px] font-medium text-[#71717A] truncate max-w-[180px] sm:max-w-[220px]">
        AI 生成标题中…
      </span>
    </span>
    <h1
      v-else
      :title="title"
      class="text-[14px] font-semibold text-[#171717] truncate max-w-[180px] sm:max-w-[220px]"
    >
      {{ title }}
    </h1>
  </div>
</template>
