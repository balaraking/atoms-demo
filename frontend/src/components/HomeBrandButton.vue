<script setup lang="ts">
import { useRouter } from "vue-router";

const router = useRouter();

function goHome() {
  router.push("/");
}
</script>

<template>
  <div class="relative inline-flex items-center shrink-0 group/home">
    <button
      type="button"
      aria-label="点击返回首页"
      data-testid="home-brand-button"
      class="atoms-home-btn relative w-7 h-7 rounded-full bg-[#171717] text-white flex items-center justify-center shrink-0 cursor-pointer transition-all duration-200 ease-out hover:scale-105 hover:bg-[#27272A] hover:shadow-[0_4px_12px_rgba(23,23,23,0.22)] hover:ring-[3px] hover:ring-[#171717]/12 active:scale-95 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-[#171717]/25"
      @click="goHome"
    >
      <!-- 默认态：Atoms 三点标识（悬停时轻旋缩放淡出） -->
      <svg
        class="w-4 h-4 text-white transition-all duration-200 ease-out group-hover/home:opacity-0 group-hover/home:scale-75 group-hover/home:-rotate-45 group-focus-within/home:opacity-0 group-focus-within/home:scale-75 group-focus-within/home:-rotate-45"
        viewBox="0 0 24 24"
        fill="currentColor"
        aria-hidden="true"
      >
        <circle cx="9.2" cy="9.2" r="3.4" />
        <circle cx="15.4" cy="14.8" r="2.5" />
        <circle cx="15.8" cy="8.4" r="1.6" />
      </svg>

      <!-- 悬停态：首页小房子图标（从微缩态弹性浮现并轻跃） -->
      <svg
        class="atoms-home-glyph absolute w-3.5 h-3.5 text-white opacity-0 scale-75 translate-y-0.5 transition-all duration-200 ease-out group-hover/home:opacity-100 group-hover/home:scale-100 group-hover/home:translate-y-0 group-focus-within/home:opacity-100 group-focus-within/home:scale-100 group-focus-within/home:translate-y-0"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="2.1"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
      >
        <path d="M3 10.5L12 3l9 7.5" />
        <path d="M5.5 9.5V19a1.5 1.5 0 001.5 1.5h10A1.5 1.5 0 0018.5 19V9.5" />
        <path d="M9.75 20.5v-5.25a.75.75 0 01.75-.75h3a.75.75 0 01.75.75v5.25" />
      </svg>
    </button>

    <!-- 悬停提示气泡：紧贴左上角按钮下方，避免左边缘裁切 -->
    <div
      role="tooltip"
      data-testid="home-brand-tooltip"
      class="pointer-events-none absolute left-0 top-full mt-2 z-50 flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[#171717] text-white text-[12px] font-medium leading-none whitespace-nowrap shadow-[0_8px_20px_rgba(0,0,0,0.18)] opacity-0 -translate-y-1 scale-95 transition-all duration-200 ease-out group-hover/home:opacity-100 group-hover/home:translate-y-0 group-hover/home:scale-100 group-focus-within/home:opacity-100 group-focus-within/home:translate-y-0 group-focus-within/home:scale-100"
    >
      <span
        class="absolute left-2.5 -top-1 w-2 h-2 bg-[#171717] rotate-45 rounded-[1px]"
        aria-hidden="true"
      ></span>
      <svg
        class="relative w-3 h-3 text-white/75 shrink-0"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="2.2"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
      >
        <path d="M15 18l-6-6 6-6" />
      </svg>
      <span class="relative">点击返回首页</span>
    </div>
  </div>
</template>
