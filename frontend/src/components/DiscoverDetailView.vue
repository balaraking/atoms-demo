<script setup lang="ts">
import { onBeforeUnmount, ref } from "vue";
import { useRouter } from "vue-router";

import { ApiError, clonePreset } from "../api";
import type { DiscoverItem } from "../data/discover";
import { projectPath } from "../projectPath";
import { useByokStore } from "../stores/byok";
import { useWorkspaceStore } from "../stores/workspace";
import ShimmerImage from "./ShimmerImage.vue";

const props = defineProps<{
  item: DiscoverItem;
  models: string[];
}>();

const emit = defineEmits<{
  back: [];
  cloned: [];
}>();

const router = useRouter();
const byok = useByokStore();
const workspace = useWorkspaceStore();

const cloning = ref(false);
const cloneError = ref("");
const bookmarked = ref(false);
const copied = ref(false);
const cloneCountOffset = ref(0);
const fullscreenOpen = ref(false);

let copyTimer: ReturnType<typeof setTimeout> | null = null;

async function copyShareLink() {
  const url = `${window.location.origin}${window.location.pathname}#/discover/${props.item.id}`;
  try {
    await navigator.clipboard.writeText(url);
  } catch {
    /* 剪贴板权限受限时仍给轻反馈 */
  }
  copied.value = true;
  if (copyTimer) clearTimeout(copyTimer);
  copyTimer = setTimeout(() => {
    copied.value = false;
  }, 1800);
}

async function handleClone() {
  if (cloning.value) return;
  cloning.value = true;
  cloneError.value = "";
  try {
    // 预置克隆：后端直接把预置源码写进新项目的工作区，不发消息、不消耗 token
    const selectedModel =
      byok.configured && byok.config?.model
        ? byok.config.model
        : props.models[0] || null;
    const project = await clonePreset(props.item.presetId, selectedModel, workspace.activeId);
    cloneCountOffset.value += 1;
    emit("cloned");
    router.push(projectPath(project));
  } catch (e) {
    cloneError.value =
      e instanceof ApiError
        ? e.status === 404
          ? "这个作品还没有预置源码，暂时无法克隆"
          : `克隆失败（${e.status}），请确认后端服务已启动`
        : "无法连接到服务端，请确认后端已启动后再试";
  } finally {
    cloning.value = false;
  }
}

onBeforeUnmount(() => {
  if (copyTimer) clearTimeout(copyTimer);
});
</script>

<template>
  <section class="w-full max-w-[1160px] mx-auto px-5 sm:px-9 pt-6 sm:pt-8 pb-14">
    <!-- Breadcrumb: 发现 > 分类 -->
    <nav aria-label="面包屑导航" class="flex items-center gap-2 text-[13px] text-[#71717A] mb-5">
      <button
        type="button"
        class="hover:text-[#171717] transition cursor-pointer"
        @click="emit('back')"
      >
        发现
      </button>
      <span aria-hidden="true" class="text-[#A1A1AA]">&gt;</span>
      <span class="font-medium text-[#171717]">{{ item.category }}</span>
    </nav>

    <!-- Header Row: Title & Stats + Right Actions (Open / Copy / Bookmark / 克隆) -->
    <div class="flex flex-wrap items-start justify-between gap-4 mb-6">
      <div class="min-w-0">
        <h1 class="text-[24px] sm:text-[30px] font-bold tracking-[-0.025em] text-[#171717] leading-tight">
          {{ item.title }}
        </h1>
        <div class="mt-2.5 flex flex-wrap items-center gap-4 text-[13.5px] text-[#71717A]">
          <span class="inline-flex items-center gap-1.5 tabular-nums">
            <svg class="w-4 h-4 text-[#8E8E93]" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
              <path stroke-linecap="round" stroke-linejoin="round" d="M2 12s3.8-6.5 10-6.5S22 12 22 12s-3.8 6.5-10 6.5S2 12 2 12z" />
              <circle cx="12" cy="12" r="2.8" />
            </svg>
            <span>{{ item.views }}</span>
          </span>

          <span class="inline-flex items-center gap-1.5 tabular-nums">
            <svg class="w-4 h-4 text-[#8E8E93]" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
              <path stroke-linecap="round" stroke-linejoin="round" d="M16 3h5v5M4 20L21 3M21 16v5h-5M15 15l6 6M4 4l5 5" />
            </svg>
            <span>{{ item.clones + cloneCountOffset }}</span>
          </span>

          <span class="inline-flex items-center gap-1.5 text-[#52525B]">
            <span class="w-5 h-5 rounded-full bg-[#3B82F6] text-white text-[11px] font-semibold flex items-center justify-center">
              {{ item.authorInitial }}
            </span>
            <span>{{ item.author }}</span>
          </span>
        </div>
      </div>

      <!-- Right Action Bar -->
      <div class="flex items-center gap-2 shrink-0">
        <button
          type="button"
          title="全屏预览"
          aria-label="全屏预览"
          class="h-9 w-9 rounded-full border border-[#E4E4E7] bg-white hover:bg-[#F4F4F5] text-[#52525B] hover:text-[#171717] flex items-center justify-center transition"
          @click="fullscreenOpen = true"
        >
          <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
            <path stroke-linecap="round" stroke-linejoin="round" d="M14 4h6v6M20 4l-7 7M10 20H4v-6M4 20l7-7" />
          </svg>
        </button>

        <button
          type="button"
          :title="copied ? '已复制链接' : '复制链接'"
          aria-label="复制链接"
          class="h-9 w-9 rounded-full border border-[#E4E4E7] bg-white hover:bg-[#F4F4F5] flex items-center justify-center transition"
          :class="copied ? 'text-[#15803D] border-[#BBF7D0] bg-[#F0FDF4]' : 'text-[#52525B] hover:text-[#171717]'"
          @click="copyShareLink"
        >
          <svg v-if="copied" class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <path stroke-linecap="round" stroke-linejoin="round" d="M5 13l4 4L19 7" />
          </svg>
          <svg v-else class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
            <path stroke-linecap="round" stroke-linejoin="round" d="M10 13a5 5 0 007.07 0l2.83-2.83a5 5 0 10-7.07-7.07L11 4.93" />
            <path stroke-linecap="round" stroke-linejoin="round" d="M14 11a5 5 0 00-7.07 0l-2.83 2.83a5 5 0 107.07 7.07L13 19.07" />
          </svg>
        </button>

        <button
          type="button"
          :title="bookmarked ? '已收藏' : '收藏'"
          :aria-pressed="bookmarked"
          aria-label="收藏"
          class="h-9 w-9 rounded-full border border-[#E4E4E7] bg-white hover:bg-[#F4F4F5] flex items-center justify-center transition"
          :class="bookmarked ? 'text-[#2563EB] border-[#BFDBFE] bg-[#EFF6FF]' : 'text-[#52525B] hover:text-[#171717]'"
          @click="bookmarked = !bookmarked"
        >
          <svg
            class="w-4 h-4"
            viewBox="0 0 24 24"
            :fill="bookmarked ? 'currentColor' : 'none'"
            stroke="currentColor"
            stroke-width="1.8"
          >
            <path stroke-linecap="round" stroke-linejoin="round" d="M6 4h12a1 1 0 011 1v16l-7-4-7 4V5a1 1 0 011-1z" />
          </svg>
        </button>

        <button
          type="button"
          :disabled="cloning"
          class="h-9 px-5 rounded-full bg-[#3B82F6] hover:bg-[#2563EB] disabled:opacity-60 text-white text-[14px] font-medium shadow-[0_2px_10px_rgba(37,99,235,0.22)] transition cursor-pointer inline-flex items-center gap-1.5"
          @click="handleClone"
        >
          <svg v-if="cloning" class="w-4 h-4 animate-spin" viewBox="0 0 24 24" fill="none">
            <circle class="opacity-30" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="3" />
            <path class="opacity-90" fill="currentColor" d="M4 12a8 8 0 018-8v3a5 5 0 00-5 5H4z" />
          </svg>
          <span>{{ cloning ? "正在克隆…" : "克隆" }}</span>
        </button>
      </div>
    </div>

    <!-- Clone Error Alert -->
    <div
      v-if="cloneError"
      role="alert"
      class="mb-5 rounded-xl bg-[#FEF2F2] border border-[#FECACA] px-4 py-2.5 text-[13px] text-[#B91C1C]"
    >
      {{ cloneError }}
    </div>

    <!-- Main Showcase Preview Stage -->
    <div class="rounded-[20px] border border-[#E6E6EA] bg-[#F5F4F0] overflow-hidden shadow-[0_4px_24px_rgba(0,0,0,0.03)]">
      <div class="aspect-[16/10] w-full bg-[#F5F4F0] overflow-hidden">
        <ShimmerImage
          :src="item.coverImage"
          :alt="item.title"
          loading="eager"
          img-class="w-full h-full object-cover"
        />
      </div>
    </div>

    <!-- Brief Description Footer -->
    <div class="mt-4 flex flex-wrap items-center justify-between gap-3 px-1 text-[13px] text-[#71717A]">
      <p class="max-w-[720px] leading-relaxed">{{ item.description }}</p>
      <span class="font-mono text-[12px] text-[#A1A1AA]">preset: {{ item.presetId }}</span>
    </div>

    <!-- Lightbox Fullscreen Preview -->
    <div
      v-if="fullscreenOpen"
      class="fixed inset-0 z-50 bg-black/70 backdrop-blur-[2px] flex items-center justify-center p-4 sm:p-8"
      @click.self="fullscreenOpen = false"
    >
      <div class="relative w-full max-w-[1100px] rounded-2xl overflow-hidden bg-white shadow-2xl">
        <button
          type="button"
          aria-label="关闭全屏预览"
          class="absolute top-3 right-3 z-10 h-9 w-9 rounded-full bg-black/60 hover:bg-black/80 text-white flex items-center justify-center transition"
          @click="fullscreenOpen = false"
        >
          <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <path stroke-linecap="round" stroke-linejoin="round" d="M6 6l12 12M18 6L6 18" />
          </svg>
        </button>
        <ShimmerImage
          :src="item.coverImage"
          :alt="item.title"
          loading="eager"
          wrapper-class="relative w-full min-h-[280px] flex items-center justify-center bg-[#F5F4F0] overflow-hidden"
          img-class="w-full h-auto max-h-[82vh] object-contain bg-[#F5F4F0]"
        />
      </div>
    </div>
  </section>
</template>
