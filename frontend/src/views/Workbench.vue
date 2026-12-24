<script setup lang="ts">
defineProps<{ pid: string }>();
</script>

<template>
  <!-- Task 9/10 实装：Chat + Preview/Editor/Terminal/Versions -->
  <div class="max-w-6xl mx-auto px-4 py-8">
    <h1 class="text-xl font-semibold">工作台（建设中）</h1>
    <p class="text-neutral-500 text-sm mt-1">project_id: {{ pid }}</p>
  </div>
</template>
