<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { useRouter } from "vue-router";

import { projectPath } from "../projectPath";
import { filterProjects, formatProjectDate, type ProjectFilter } from "../projectsMeta";
import type { Project } from "../types";
import ProjectThumbnail from "./ProjectThumbnail.vue";

const props = defineProps<{
  projects: Project[];
  loading: boolean;
  error: string;
  favoriteError?: string;
}>();

const emit = defineEmits<{
  refresh: [];
  goHome: [];
  toggleFavorite: [projectId: string, favorited: boolean];
  renameProject: [project: Project];
  deleteProject: [project: Project];
}>();

const router = useRouter();

const filter = ref<ProjectFilter>("all");
const openMenuId = ref<string | null>(null);

const visibleProjects = computed(() => filterProjects(props.projects, filter.value));

const favoriteCount = computed(() => props.projects.filter((p) => Boolean(p.favorited)).length);

function isFavorite(p: Project): boolean {
  return Boolean(p.favorited);
}

function onToggleFavorite(p: Project) {
  openMenuId.value = null;
  emit("toggleFavorite", p.id, !isFavorite(p));
}

function onRename(p: Project) {
  openMenuId.value = null;
  emit("renameProject", p);
}

function onDelete(p: Project) {
  openMenuId.value = null;
  emit("deleteProject", p);
}

function openProject(p: Project) {
  openMenuId.value = null;
  router.push(projectPath(p));
}

function toggleMenu(id: string) {
  openMenuId.value = openMenuId.value === id ? null : id;
}

function onDocClick() {
  if (openMenuId.value !== null) {
    openMenuId.value = null;
  }
}

function onKeydown(ev: KeyboardEvent) {
  if (ev.key === "Escape" && openMenuId.value !== null) {
    openMenuId.value = null;
  }
}

onMounted(() => {
  document.addEventListener("click", onDocClick);
  document.addEventListener("keydown", onKeydown);
});

onBeforeUnmount(() => {
  document.removeEventListener("click", onDocClick);
  document.removeEventListener("keydown", onKeydown);
});
</script>

<template>
  <section class="w-full max-w-[1160px] mx-auto px-5 sm:px-9 pt-7 sm:pt-9 pb-14">
    <!-- Header -->
    <div class="flex items-center justify-between gap-4">
      <h1 class="text-[22px] sm:text-[24px] font-semibold tracking-[-0.02em] text-[#171717]">
        项目
      </h1>

      <button
        type="button"
        :disabled="loading"
        class="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg text-[13px] text-[#71717A] hover:text-[#171717] hover:bg-[#EFEFF2] disabled:opacity-60 transition"
        @click="emit('refresh')"
      >
        <svg
          class="w-3.5 h-3.5"
          :class="loading ? 'animate-spin' : ''"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="1.8"
        >
          <path stroke-linecap="round" stroke-linejoin="round" d="M21 12a9 9 0 11-2.64-6.36L21 8" />
          <path stroke-linecap="round" stroke-linejoin="round" d="M21 3v5h-5" />
        </svg>
        <span>{{ loading ? "加载中…" : "刷新" }}</span>
      </button>
    </div>

    <!-- Filter Pills (全部 / 已收藏) -->
    <div class="mt-6 mb-6 flex items-center gap-2" role="tablist" aria-label="项目筛选">
      <button
        type="button"
        role="tab"
        :aria-selected="filter === 'all'"
        class="px-4 py-1.5 rounded-full text-[13px] transition whitespace-nowrap"
        :class="
          filter === 'all'
            ? 'bg-[#E9E9EC] text-[#171717] font-medium'
            : 'text-[#71717A] hover:text-[#171717] hover:bg-[#EFEFF2]'
        "
        @click="filter = 'all'"
      >
        全部
      </button>

      <button
        type="button"
        role="tab"
        :aria-selected="filter === 'favorites'"
        class="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-full text-[13px] transition whitespace-nowrap"
        :class="
          filter === 'favorites'
            ? 'bg-[#E9E9EC] text-[#171717] font-medium'
            : 'text-[#71717A] hover:text-[#171717] hover:bg-[#EFEFF2]'
        "
        @click="filter = 'favorites'"
      >
        <span>已收藏</span>
        <span v-if="favoriteCount > 0" class="text-[11px] text-[#71717A] tabular-nums">
          {{ favoriteCount }}
        </span>
      </button>
    </div>

    <!-- Favorite Persistence Error Feedback -->
    <div
      v-if="favoriteError"
      role="alert"
      class="mb-5 rounded-xl bg-[#FEF2F2] border border-[#FECACA] px-4 py-2.5 text-[13px] text-[#B91C1C]"
    >
      {{ favoriteError }}
    </div>

    <!-- Loading Skeleton -->
    <div v-if="loading" role="status" aria-live="polite" aria-label="正在加载项目列表" class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
      <div
        v-for="i in 6"
        :key="i"
        class="rounded-[18px] border border-[#E6E6EA] bg-white overflow-hidden"
      >
        <div class="aspect-[16/10] atoms-shimmer"></div>
        <div class="px-4 py-3.5 space-y-2.5 border-t border-[#F1F1F4]">
          <div class="h-4 w-2/3 rounded-md atoms-shimmer"></div>
          <div class="h-3 w-1/3 rounded-md atoms-shimmer"></div>
        </div>
      </div>
    </div>

    <!-- Empty State -->
    <div
      v-else-if="visibleProjects.length === 0"
      class="rounded-2xl border border-dashed border-[#E2E2E7] bg-white/80 px-6 py-16 text-center"
    >
      <div class="mx-auto mb-3.5 w-11 h-11 rounded-2xl bg-[#F4F4F5] flex items-center justify-center text-[#71717A]">
        <svg class="w-5 h-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75">
          <path stroke-linecap="round" stroke-linejoin="round" d="M4 7.5A2.5 2.5 0 016.5 5h11A2.5 2.5 0 0120 7.5v9a2.5 2.5 0 01-2.5 2.5h-11A2.5 2.5 0 014 16.5v-9z" />
          <path stroke-linecap="round" d="M8 9.5h8" />
        </svg>
      </div>
      <div class="text-[15px] font-medium text-[#171717]">
        {{ filter === "favorites" ? "暂无收藏项目" : "暂无历史项目" }}
      </div>
      <p class="mt-1.5 text-[13px] text-[#71717A]">
        {{
          filter === "favorites"
            ? "在项目卡片的「···」菜单中点击收藏，即可将常用项目归档到这里。"
            : error
              ? `${error}，连接后端或新建应用后会在这里展示。`
              : "在首页输入想法并开始构建后，历史项目会展示在这里。"
        }}
      </p>
      <button
        v-if="filter === 'favorites'"
        type="button"
        class="mt-5 inline-flex items-center h-9 px-4 rounded-xl bg-[#F4F4F5] hover:bg-[#E4E4E7] text-[13px] font-medium text-[#171717] transition"
        @click="filter = 'all'"
      >
        查看全部项目
      </button>
      <button
        v-else
        type="button"
        class="mt-5 inline-flex items-center h-9 px-4 rounded-xl bg-[#171717] hover:bg-[#27272A] text-[13px] font-medium text-white transition"
        @click="emit('goHome')"
      >
        去首页创建项目
      </button>
    </div>

    <!-- 3-Column Historical Projects Grid -->
    <div v-else class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
      <article
        v-for="p in visibleProjects"
        :key="p.id"
        class="group relative rounded-[18px] bg-white border border-[#E6E6EA] hover:border-[#CFCFD8] shadow-[0_1px_3px_rgba(0,0,0,0.02)] hover:shadow-[0_8px_24px_rgba(0,0,0,0.05)] transition flex flex-col cursor-pointer"
        @click="openProject(p)"
      >
        <!-- 16:10 Project Thumbnail Surface (real first-screen preview or Atoms emblem) -->
        <div class="rounded-t-[17px] overflow-hidden">
          <ProjectThumbnail :project="p">
            <!-- Mode Label for Slides -->
            <span
              v-if="p.mode === 'slides'"
              class="absolute top-3 left-3 z-10 px-2 py-0.5 rounded-md bg-white/85 backdrop-blur-xs text-[11px] font-medium text-[#52525B]"
            >
              幻灯片
            </span>

            <!-- Favorite Indicator -->
            <span
              v-if="isFavorite(p)"
              title="已收藏"
              class="absolute top-3 right-3 z-10 h-7 w-7 rounded-full bg-white/92 border border-[#ECECEF] flex items-center justify-center text-[#D97706] shadow-[0_1px_2px_rgba(0,0,0,0.04)]"
            >
              <svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <path d="M12 2.75l2.92 5.92 6.53.95-4.72 4.6 1.11 6.5L12 17.65l-5.84 3.07 1.11-6.5-4.72-4.6 6.53-.95L12 2.75z" />
              </svg>
            </span>
          </ProjectThumbnail>
        </div>

        <!-- Card Footer -->
        <div class="px-4 py-3.5 flex items-center justify-between gap-3 border-t border-[#F1F1F4]">
          <div class="min-w-0 flex-1">
            <h2 class="text-[14px] font-medium text-[#171717] truncate">
              {{ p.name }}
            </h2>
            <div class="mt-1 text-[12px] text-[#8E8E93] tabular-nums">
              {{ formatProjectDate(p.updated_at || p.created_at) }}
            </div>
          </div>

          <!-- Context Menu Trigger (...) -->
          <div class="relative shrink-0" @click.stop>
            <button
              type="button"
              :aria-label="`更多操作：${p.name}`"
              aria-haspopup="menu"
              :aria-expanded="openMenuId === p.id"
              class="h-8 w-8 rounded-lg flex items-center justify-center text-[#71717A] hover:text-[#171717] hover:bg-[#F4F4F5] transition"
              @click="toggleMenu(p.id)"
            >
              <svg class="w-4 h-4" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <circle cx="5.5" cy="12" r="1.6" />
                <circle cx="12" cy="12" r="1.6" />
                <circle cx="18.5" cy="12" r="1.6" />
              </svg>
            </button>

            <div
              v-if="openMenuId === p.id"
              role="menu"
              class="absolute right-0 top-full mt-1.5 z-30 w-[148px] rounded-xl bg-white border border-[#E6E6EA] shadow-[0_12px_32px_rgba(0,0,0,0.09)] p-1"
            >
              <button
                type="button"
                role="menuitem"
                class="w-full text-left px-3 py-2 rounded-lg text-[13px] text-[#27272A] hover:bg-[#F4F4F5] transition flex items-center gap-2"
                @click="openProject(p)"
              >
                <span>打开项目</span>
              </button>

              <button
                type="button"
                role="menuitem"
                class="w-full text-left px-3 py-2 rounded-lg text-[13px] text-[#27272A] hover:bg-[#F4F4F5] transition flex items-center gap-2"
                @click="onToggleFavorite(p)"
              >
                <span>{{ isFavorite(p) ? "取消收藏" : "收藏项目" }}</span>
              </button>

              <button
                type="button"
                role="menuitem"
                class="w-full text-left px-3 py-2 rounded-lg text-[13px] text-[#27272A] hover:bg-[#F4F4F5] transition flex items-center gap-2"
                @click="onRename(p)"
              >
                <span>重命名</span>
              </button>

              <a
                role="menuitem"
                :href="`/api/projects/${p.id}/export`"
                download
                class="w-full text-left px-3 py-2 rounded-lg text-[13px] text-[#27272A] hover:bg-[#F4F4F5] transition flex items-center gap-2"
                @click="openMenuId = null"
              >
                <span>导出 ZIP</span>
              </a>

              <div class="my-1 border-t border-[#F1F1F4]"></div>

              <button
                type="button"
                role="menuitem"
                class="w-full text-left px-3 py-2 rounded-lg text-[13px] text-[#DC2626] hover:bg-[#FEF2F2] transition flex items-center gap-2"
                @click="onDelete(p)"
              >
                <span>删除项目</span>
              </button>
            </div>
          </div>
        </div>
      </article>
    </div>
  </section>
</template>
