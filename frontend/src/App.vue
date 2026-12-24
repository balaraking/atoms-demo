<script setup lang="ts">
import { RouterLink, RouterView } from "vue-router";
</script>

<template>
  <div class="min-h-screen flex flex-col">
    <header class="border-b border-neutral-200 dark:border-neutral-800 bg-white/80 dark:bg-neutral-900/80 backdrop-blur sticky top-0 z-10">
      <div class="max-w-6xl mx-auto px-4 py-3 flex items-center gap-3">
        <RouterLink to="/" class="flex items-center gap-2 font-bold text-lg tracking-tight">
          <span class="inline-block w-2.5 h-2.5 rounded-full bg-gradient-to-br from-violet-500 to-sky-400"></span>
          Atoms&nbsp;Demo
        </RouterLink>
        <span class="text-xs text-neutral-500 hidden sm:inline">
          智能体驱动的应用构建器 · Engineer / Team 双模式
        </span>
      </div>
    </header>
    <main class="flex-1">
      <RouterView />
    </main>
  </div>
</template>
