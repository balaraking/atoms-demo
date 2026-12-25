<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from "vue";
import { useRouter } from "vue-router";

import { projectPath } from "../projectPath";
import { formatProjectDate } from "../projectsMeta";
import type { Project } from "../types";
import ProjectThumbnail from "./ProjectThumbnail.vue";

defineProps<{ projects: Project[] }>();

const emit = defineEmits<{
  toggleFavorite: [projectId: string, favorited: boolean];
  renameProject: [project: Project];
  deleteProject: [project: Project];
}>();

const router = useRouter();
const openMenuId = ref<string | null>(null);

function open(p: Project) {
  openMenuId.value = null;
  router.push(projectPath(p));
}

function toggleMenu(id: string) {
  openMenuId.value = openMenuId.value === id ? null : id;
}

function onToggleFavorite(p: Project) {
  openMenuId.value = null;
  emit("toggleFavorite", p.id, !p.favorited);
}

function onRename(p: Project) {
  openMenuId.value = null;
  emit("renameProject", p);
}

function onDelete(p: Project) {
  openMenuId.value = null;
  emit("deleteProject", p);
}

function onDocClick() {
  if (openMenuId.value !== null) openMenuId.value = null;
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
  <div
    v-if="projects.length === 0"
    class="rounded-2xl border border-dashed border-[#E4E4E7] bg-[#FAFAFA]/70 px-6 py-12 text-center"
  >
    <p class="text-[14px] font-medium text-[#3F3F46]">还没有项目</p>
    <p class="mt-1 text-[13px] text-[#8E8E93]">在上方输入框描述你的想法，或切换到「模板」一键填入参考图与提示词。</p>
  </div>

  <div v-else class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
    <article
      v-for="p in projects"
      :key="p.id"
      class="group relative rounded-[16px] border border-[#EAEAEE] bg-white hover:border-[#CFCFD8] shadow-[0_1px_2px_rgba(0,0,0,0.02)] hover:shadow-[0_8px_24px_rgba(0,0,0,0.05)] transition flex flex-col cursor-pointer"
      @click="open(p)"
    >
      <!-- First-Screen Artifact Screenshot Thumbnail (or clean Atoms emblem when no artifact yet) -->
      <div class="rounded-t-[15px] overflow-hidden border-b border-[#F1F1F4]">
        <ProjectThumbnail :project="p">
          <span
            v-if="p.favorited"
            title="已收藏"
            class="absolute top-2.5 right-2.5 z-10 h-7 w-7 rounded-full bg-white/92 border border-[#ECECEF] flex items-center justify-center text-[#D97706] shadow-[0_1px_2px_rgba(0,0,0,0.05)]"
          >
            <svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <path d="M12 2.75l2.92 5.92 6.53.95-4.72 4.6 1.11 6.5L12 17.65l-5.84 3.07 1.11-6.5-4.72-4.6 6.53-.95L12 2.75z" />
            </svg>
          </span>
        </ProjectThumbnail>
      </div>

      <!-- Clean Footer matching reference (Title + Date + ... menu) -->
      <div class="px-4 py-3.5 flex items-center justify-between gap-2.5">
        <div class="min-w-0 flex-1">
          <div class="text-[14.5px] font-semibold text-[#171717] truncate group-hover:text-[#2563EB] transition">
            {{ p.name }}
          </div>
          <div class="mt-0.5 text-[12.5px] text-[#8E8E93] tabular-nums">
            {{ formatProjectDate(p.updated_at || p.created_at) }}
          </div>
        </div>

        <!-- Context Menu (...) -->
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
              <circle cx="5.5" cy="12" r="1.5" />
              <circle cx="12" cy="12" r="1.5" />
              <circle cx="18.5" cy="12" r="1.5" />
            </svg>
          </button>

          <div
            v-if="openMenuId === p.id"
            role="menu"
            class="absolute right-0 bottom-full mb-1.5 z-30 w-[144px] rounded-xl bg-white border border-[#E6E6EA] shadow-[0_12px_32px_rgba(0,0,0,0.09)] p-1"
          >
            <button
              type="button"
              role="menuitem"
              class="w-full text-left px-3 py-2 rounded-lg text-[13px] text-[#27272A] hover:bg-[#F4F4F5] transition"
              @click="open(p)"
            >
              打开项目
            </button>
            <button
              type="button"
              role="menuitem"
              class="w-full text-left px-3 py-2 rounded-lg text-[13px] text-[#27272A] hover:bg-[#F4F4F5] transition"
              @click="onToggleFavorite(p)"
            >
              {{ p.favorited ? "取消收藏" : "收藏项目" }}
            </button>
            <button
              type="button"
              role="menuitem"
              class="w-full text-left px-3 py-2 rounded-lg text-[13px] text-[#27272A] hover:bg-[#F4F4F5] transition"
              @click="onRename(p)"
            >
              重命名
            </button>
            <a
              role="menuitem"
              :href="`/api/projects/${p.id}/export`"
              download
              class="block w-full text-left px-3 py-2 rounded-lg text-[13px] text-[#27272A] hover:bg-[#F4F4F5] transition"
              @click="openMenuId = null"
            >
              导出 ZIP
            </a>
            <div class="my-1 border-t border-[#F1F1F4]"></div>
            <button
              type="button"
              role="menuitem"
              class="w-full text-left px-3 py-2 rounded-lg text-[13px] text-[#DC2626] hover:bg-[#FEF2F2] transition"
              @click="onDelete(p)"
            >
              删除项目
            </button>
          </div>
        </div>
      </div>
    </article>
  </div>
</template>
