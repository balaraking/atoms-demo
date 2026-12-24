<script setup lang="ts">
import { useRouter } from "vue-router";

import { projectPath } from "../projectPath";
import type { Project } from "../types";

defineProps<{ projects: Project[] }>();
const router = useRouter();

function open(p: Project) {
  router.push(projectPath(p));
}

function modeLabel(mode: Project["mode"]): string {
  if (mode === "slides") return "幻灯片";
  return mode === "team" ? "Team 团队" : "Engineer";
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
  <div
    v-if="projects.length === 0"
    class="rounded-2xl border border-dashed border-[#E4E4E7] bg-[#FAFAFA]/70 px-6 py-12 text-center"
  >
    <p class="text-[14px] font-medium text-[#3F3F46]">还没有项目</p>
    <p class="mt-1 text-[13px] text-[#8E8E93]">在上方输入框描述你的想法，或切换到「模板」一键填入示例。</p>
  </div>

  <div v-else class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
    <button
      v-for="p in projects"
      :key="p.id"
      type="button"
      class="group text-left rounded-2xl border border-[#ECECEF] bg-white hover:border-[#CFCFD8] hover:shadow-[0_6px_24px_rgba(0,0,0,0.04)] transition overflow-hidden flex flex-col"
      @click="open(p)"
    >
      <!-- Minimalist wireframe thumbnail -->
      <div
        class="h-[116px] w-full border-b border-[#F1F1F4] px-4 pt-3.5 pb-3 flex flex-col justify-between"
        :class="p.mode === 'team' ? 'bg-[#F6F7FB]' : 'bg-[#F8F8FA]'"
      >
        <div class="flex items-center justify-between">
          <div class="flex items-center gap-1.5">
            <span class="w-2 h-2 rounded-full bg-[#D4D4D8]"></span>
            <span class="w-2 h-2 rounded-full bg-[#E4E4E7]"></span>
            <span class="w-2 h-2 rounded-full bg-[#E4E4E7]"></span>
          </div>
          <span class="text-[11px] font-mono text-[#A1A1AA]">/preview</span>
        </div>

        <div class="rounded-lg bg-white border border-[#EBEBEF] p-2.5 shadow-[0_1px_2px_rgba(0,0,0,0.02)]">
          <div class="h-2 w-2/5 rounded bg-[#E4E4E7]"></div>
          <div class="mt-2 grid grid-cols-3 gap-1.5">
            <div class="h-6 rounded bg-[#F4F4F5]"></div>
            <div class="h-6 rounded bg-[#F4F4F5]"></div>
            <div class="h-6 rounded bg-[#F4F4F5]"></div>
          </div>
        </div>
      </div>

      <!-- Card Body -->
      <div class="p-4 flex-1 flex flex-col justify-between gap-2.5">
        <div class="text-[14px] font-semibold text-[#171717] truncate group-hover:text-[#2563EB] transition">
          {{ p.name }}
        </div>
        <div class="flex items-center gap-1.5 text-[12px] text-[#71717A] truncate">
          <span>{{ modeLabel(p.mode) }}</span>
          <template v-if="p.model">
            <span aria-hidden="true">·</span>
            <span class="truncate">{{ p.model }}</span>
          </template>
          <span aria-hidden="true">·</span>
          <span class="shrink-0 tabular-nums">{{ timeAgo(p.updated_at) }}更新</span>
        </div>
      </div>
    </button>
  </div>
</template>
