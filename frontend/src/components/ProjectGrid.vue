<script setup lang="ts">
import { computed } from "vue";
import { useRouter } from "vue-router";

import type { Project } from "../types";

const props = defineProps<{ projects: Project[] }>();
const router = useRouter();

const modeBadge = computed(() => ({
  engineer: { label: "Engineer", cls: "bg-sky-100 text-sky-700 dark:bg-sky-900/50 dark:text-sky-300" },
  team: { label: "Team", cls: "bg-violet-100 text-violet-700 dark:bg-violet-900/50 dark:text-violet-300" },
}));

function open(p: Project) {
  router.push(`/w/${p.id}`);
}

function timeAgo(iso: string): string {
  const ms = Date.now() - new Date(iso + (iso.endsWith("Z") ? "" : "Z")).getTime();
  if (!Number.isFinite(ms)) return iso;
  const minutes = Math.floor(ms / 60000);
  if (minutes < 1) return "刚刚";
  if (minutes < 60) return `${minutes} 分钟前`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} 小时前`;
  return `${Math.floor(hours / 24)} 天前`;
}
</script>

<template>
  <div v-if="projects.length === 0" class="rounded-xl border border-dashed border-neutral-300 dark:border-neutral-700 p-10 text-center text-neutral-500">
    还没有项目——用上面表单开始第一个吧 ✨
  </div>
  <div v-else class="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
    <button
      v-for="p in projects"
      :key="p.id"
      class="text-left rounded-xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 p-4 hover:border-violet-400 dark:hover:border-violet-600 hover:shadow-md transition group"
      @click="open(p)"
    >
      <div class="flex items-center gap-2 mb-2">
        <span
          class="text-[11px] font-medium px-2 py-0.5 rounded-full"
          :class="modeBadge[p.mode].cls"
        >
          {{ modeBadge[p.mode].label }}
        </span>
        <span v-if="p.model" class="text-[11px] text-neutral-400 truncate">{{ p.model }}</span>
      </div>
      <div class="font-semibold truncate group-hover:text-violet-600 dark:group-hover:text-violet-400">
        {{ p.name }}
      </div>
      <div class="text-xs text-neutral-500 mt-2">{{ timeAgo(p.updated_at) }}更新</div>
    </button>
  </div>
</template>
