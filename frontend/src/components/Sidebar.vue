<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useRouter } from "vue-router";

import { projectPath } from "../projectPath";
import { computeMenuPosition, computePreviewPosition, type FloatingPosition } from "../sidebarPopover";
import { useByokStore } from "../stores/byok";
import { useProjectTitlesStore } from "../stores/projectTitles";
import { useWorkspaceStore } from "../stores/workspace";
import type { GatewayStatus, Project } from "../types";
import ProjectThumbnail from "./ProjectThumbnail.vue";

export type SidebarNavKey = "home" | "projects" | "templates" | "schedules";

const props = defineProps<{
  activeNav: SidebarNavKey;
  projects: Project[];
  loading?: boolean;
  gateway: GatewayStatus | null;
  mobileOpen?: boolean;
}>();

const emit = defineEmits<{
  collapse: [];
  closeMobile: [];
  navigate: [key: SidebarNavKey];
  refresh: [];
  switchWorkspace: [workspaceId: string];
  toggleFavorite: [projectId: string, favorited: boolean];
  renameProject: [project: Project];
  deleteProject: [project: Project];
}>();

const router = useRouter();
const byok = useByokStore();
const projectTitles = useProjectTitlesStore();
const workspace = useWorkspaceStore();

const asideEl = ref<HTMLElement | null>(null);
const wsMenuOpen = ref(false);
const wsMenuEl = ref<HTMLElement | null>(null);

// 悬停预览浮层状态
const hoveredProjectId = ref<string | null>(null);
const previewPos = ref<FloatingPosition>({ left: 254, top: 200 });
let hoverShowTimer: ReturnType<typeof setTimeout> | null = null;
let hoverHideTimer: ReturnType<typeof setTimeout> | null = null;

// 「···」操作菜单浮层状态
const menuProjectId = ref<string | null>(null);
const menuPos = ref<FloatingPosition>({ left: 204, top: 260 });
const menuEl = ref<HTMLElement | null>(null);

const hoveredProject = computed<Project | null>(() => {
  if (!hoveredProjectId.value || menuProjectId.value || wsMenuOpen.value || props.mobileOpen) {
    return null;
  }
  return props.projects.find((p) => p.id === hoveredProjectId.value) ?? null;
});

const menuProject = computed<Project | null>(() => {
  if (!menuProjectId.value) return null;
  return props.projects.find((p) => p.id === menuProjectId.value) ?? null;
});

function clearHoverTimers() {
  if (hoverShowTimer) {
    clearTimeout(hoverShowTimer);
    hoverShowTimer = null;
  }
  if (hoverHideTimer) {
    clearTimeout(hoverHideTimer);
    hoverHideTimer = null;
  }
}

function hideHoverPreview() {
  clearHoverTimers();
  hoveredProjectId.value = null;
}

function closeProjectMenu() {
  menuProjectId.value = null;
}

function scheduleHideHoverPreview() {
  if (hoverShowTimer) {
    clearTimeout(hoverShowTimer);
    hoverShowTimer = null;
  }
  if (hoverHideTimer) clearTimeout(hoverHideTimer);
  hoverHideTimer = setTimeout(() => {
    hoverHideTimer = null;
    hoveredProjectId.value = null;
  }, 140);
}

function onProjectMouseEnter(p: Project, ev: MouseEvent) {
  if (props.mobileOpen || menuProjectId.value || wsMenuOpen.value) return;
  if (typeof window !== "undefined" && window.innerWidth < 768) return;
  if (hoverHideTimer) {
    clearTimeout(hoverHideTimer);
    hoverHideTimer = null;
  }
  const rowEl = ev.currentTarget as HTMLElement | null;
  if (!rowEl) return;
  const rowRect = rowEl.getBoundingClientRect();
  const sidebarRight = asideEl.value?.getBoundingClientRect().right ?? 244;
  const nextPos = computePreviewPosition(rowRect, sidebarRight, {
    width: window.innerWidth,
    height: window.innerHeight,
  });

  if (hoveredProjectId.value) {
    // 已有预览展开时直接切换，零闪烁
    previewPos.value = nextPos;
    hoveredProjectId.value = p.id;
    return;
  }
  if (hoverShowTimer) clearTimeout(hoverShowTimer);
  hoverShowTimer = setTimeout(() => {
    hoverShowTimer = null;
    if (menuProjectId.value || wsMenuOpen.value) return;
    previewPos.value = nextPos;
    hoveredProjectId.value = p.id;
  }, 150);
}

function onPreviewCardEnter() {
  if (hoverHideTimer) {
    clearTimeout(hoverHideTimer);
    hoverHideTimer = null;
  }
}

function toggleProjectMenu(p: Project, ev: MouseEvent) {
  ev.stopPropagation();
  hideHoverPreview();
  wsMenuOpen.value = false;
  if (menuProjectId.value === p.id) {
    menuProjectId.value = null;
    return;
  }
  const btn = ev.currentTarget as HTMLElement | null;
  if (btn && typeof window !== "undefined") {
    menuPos.value = computeMenuPosition(btn.getBoundingClientRect(), {
      width: window.innerWidth,
      height: window.innerHeight,
    });
  }
  menuProjectId.value = p.id;
}

function onMenuToggleFavorite(p: Project) {
  closeProjectMenu();
  emit("toggleFavorite", p.id, !Boolean(p.favorited));
}

function onMenuRename(p: Project) {
  closeProjectMenu();
  emit("renameProject", p);
}

function onMenuDelete(p: Project) {
  closeProjectMenu();
  emit("deleteProject", p);
}

function openProject(p: Project) {
  hideHoverPreview();
  closeProjectMenu();
  emit("closeMobile");
  router.push(projectPath(p));
}

function onNavClick(key: SidebarNavKey) {
  hideHoverPreview();
  closeProjectMenu();
  emit("navigate", key);
  emit("closeMobile");
}

function selectWorkspace(id: string) {
  wsMenuOpen.value = false;
  if (id !== workspace.activeId) {
    workspace.select(id);
    emit("switchWorkspace", id);
  }
}

function openCreateWorkspace() {
  wsMenuOpen.value = false;
  workspace.openCreateModal();
}

function workspaceInitial(name: string): string {
  const ch = (name || "A").trim().charAt(0);
  return ch ? ch.toUpperCase() : "A";
}

function onDocClick(ev: MouseEvent) {
  const target = ev.target as Node;
  if (wsMenuOpen.value && wsMenuEl.value && !wsMenuEl.value.contains(target)) {
    wsMenuOpen.value = false;
  }
  if (menuProjectId.value && menuEl.value && !menuEl.value.contains(target)) {
    menuProjectId.value = null;
  }
}

function onKeydown(ev: KeyboardEvent) {
  if (ev.key === "Escape") {
    if (menuProjectId.value) closeProjectMenu();
    if (wsMenuOpen.value) wsMenuOpen.value = false;
    if (hoveredProjectId.value) hideHoverPreview();
  }
}

function onViewportChange() {
  hideHoverPreview();
  closeProjectMenu();
}

watch(
  () => props.projects,
  () => {
    if (menuProjectId.value && !props.projects.some((p) => p.id === menuProjectId.value)) {
      menuProjectId.value = null;
    }
    if (hoveredProjectId.value && !props.projects.some((p) => p.id === hoveredProjectId.value)) {
      hoveredProjectId.value = null;
    }
  },
);

onMounted(() => {
  document.addEventListener("click", onDocClick);
  document.addEventListener("keydown", onKeydown);
  window.addEventListener("resize", onViewportChange);
});
onBeforeUnmount(() => {
  clearHoverTimers();
  document.removeEventListener("click", onDocClick);
  document.removeEventListener("keydown", onKeydown);
  window.removeEventListener("resize", onViewportChange);
});
</script>

<template>
  <aside
    ref="asideEl"
    class="flex flex-col h-full w-[244px] shrink-0 bg-[#F7F7F7] border-r border-[#EBEBEF] select-none"
    aria-label="主导航侧边栏"
  >
    <!-- Brand Header -->
    <div class="flex items-center justify-between px-4 pt-3.5 pb-2.5">
      <button
        type="button"
        class="flex items-center gap-2.5 text-left focus:outline-none"
        @click="onNavClick('home')"
      >
        <span class="w-6 h-6 rounded-full bg-[#171717] flex items-center justify-center shrink-0">
          <svg class="w-4 h-4 text-white" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
            <circle cx="9.2" cy="9.2" r="3.4" />
            <circle cx="15.4" cy="14.8" r="2.5" />
            <circle cx="15.8" cy="8.4" r="1.6" />
          </svg>
        </span>
        <span class="text-[17px] font-bold tracking-[-0.02em] text-[#171717] whitespace-nowrap">
          Atoms
        </span>
      </button>

      <button
        type="button"
        aria-label="收起侧边栏"
        title="收起侧边栏"
        class="h-7 w-7 rounded-lg flex items-center justify-center text-[#71717A] hover:text-[#171717] hover:bg-[#EAEAEF] transition"
        @click="mobileOpen ? emit('closeMobile') : emit('collapse')"
      >
        <svg class="w-[17px] h-[17px]" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75">
          <rect x="3" y="4" width="18" height="16" rx="2.5" />
          <path d="M9 4v16" />
        </svg>
      </button>
    </div>

    <!-- Workspace Switcher & Creator Dropdown -->
    <div ref="wsMenuEl" class="relative px-3 pb-2.5">
      <button
        type="button"
        aria-haspopup="menu"
        :aria-expanded="wsMenuOpen"
        class="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-xl bg-white/85 hover:bg-white border border-[#E6E6EA] transition text-left shadow-[0_1px_2px_rgba(0,0,0,0.02)]"
        @click.stop="wsMenuOpen = !wsMenuOpen"
      >
        <span class="w-6 h-6 rounded-[7px] bg-[#18181B] flex items-center justify-center text-[12px] font-bold text-white shrink-0">
          {{ workspaceInitial(workspace.activeName) }}
        </span>
        <span class="min-w-0 flex-1">
          <span class="block text-[13px] font-medium text-[#171717] truncate">
            {{ workspace.activeName }}
          </span>
        </span>
        <svg
          class="w-3.5 h-3.5 text-[#71717A] shrink-0 transition-transform"
          :class="wsMenuOpen ? 'rotate-180' : ''"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
        >
          <path stroke-linecap="round" stroke-linejoin="round" d="M6 9l6 6 6-6" />
        </svg>
      </button>

      <div
        v-if="wsMenuOpen"
        role="menu"
        class="absolute left-3 right-3 top-full mt-1.5 z-40 rounded-2xl bg-white border border-[#E6E6EA] shadow-[0_12px_36px_rgba(0,0,0,0.1)] p-1.5"
      >
        <div class="px-2.5 py-1 text-[11px] font-medium text-[#8E8E93]">切换工作区</div>
        <div class="max-h-[220px] overflow-y-auto space-y-0.5">
          <button
            v-for="ws in workspace.list"
            :key="ws.id"
            type="button"
            role="menuitem"
            class="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-xl text-left transition"
            :class="ws.id === workspace.activeId ? 'bg-[#F4F4F5] text-[#171717]' : 'text-[#3F3F46] hover:bg-[#FAFAFA]'"
            @click="selectWorkspace(ws.id)"
          >
            <span class="flex items-center gap-2 min-w-0">
              <span class="w-5 h-5 rounded-md bg-[#18181B] text-white text-[11px] font-semibold flex items-center justify-center shrink-0">
                {{ workspaceInitial(ws.name) }}
              </span>
              <span class="text-[13px] font-medium truncate">{{ ws.name }}</span>
            </span>
            <span class="flex items-center gap-1.5 shrink-0">
              <span class="text-[11px] text-[#8E8E93] tabular-nums">{{ ws.project_count }}</span>
              <svg
                v-if="ws.id === workspace.activeId"
                class="w-3.5 h-3.5 text-[#171717]"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2.2"
              >
                <path stroke-linecap="round" stroke-linejoin="round" d="M5 13l4 4L19 7" />
              </svg>
            </span>
          </button>
        </div>
        <div class="my-1 border-t border-[#F1F1F4]"></div>
        <button
          type="button"
          role="menuitem"
          class="w-full flex items-center gap-2 px-2.5 py-2 rounded-xl text-[13px] font-medium text-[#171717] hover:bg-[#F4F4F5] transition"
          @click="openCreateWorkspace"
        >
          <svg class="w-4 h-4 text-[#52525B] shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <path stroke-linecap="round" stroke-linejoin="round" d="M12 5v14M5 12h14" />
          </svg>
          <span>新建工作区</span>
        </button>
      </div>
    </div>

    <!-- Primary Nav + Recent -->
    <div class="flex-1 overflow-y-auto px-3 space-y-6 pb-4" @scroll="onViewportChange">
      <nav class="space-y-0.5" aria-label="工作区导航">
        <button
          type="button"
          class="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-xl text-[14px] transition whitespace-nowrap"
          :class="
            activeNav === 'home'
              ? 'bg-[#E9E9EC] text-[#171717] font-medium'
              : 'text-[#3F3F46] hover:bg-[#EFEFF2] hover:text-[#171717]'
          "
          @click="onNavClick('home')"
        >
          <svg class="w-[17px] h-[17px] shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
            <path stroke-linecap="round" stroke-linejoin="round" d="M3 10.5L12 3l9 7.5V20a1 1 0 01-1 1h-5.5v-6.5h-5V21H4a1 1 0 01-1-1v-9.5z" />
          </svg>
          <span>首页</span>
        </button>

        <button
          type="button"
          class="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-xl text-[14px] transition whitespace-nowrap"
          :class="
            activeNav === 'templates'
              ? 'bg-[#E9E9EC] text-[#171717] font-medium'
              : 'text-[#3F3F46] hover:bg-[#EFEFF2] hover:text-[#171717]'
          "
          @click="onNavClick('templates')"
        >
          <svg class="w-[17px] h-[17px] shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
            <circle cx="12" cy="12" r="9" />
            <polygon points="15.5 8.5 13.7 13.7 8.5 15.5 10.3 10.3 15.5 8.5" stroke-linejoin="round" />
          </svg>
          <span>模板</span>
        </button>

        <button
          type="button"
          class="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-xl text-[14px] transition whitespace-nowrap"
          :class="
            activeNav === 'projects'
              ? 'bg-[#E9E9EC] text-[#171717] font-medium'
              : 'text-[#3F3F46] hover:bg-[#EFEFF2] hover:text-[#171717]'
          "
          @click="onNavClick('projects')"
        >
          <span class="flex items-center gap-2.5">
            <svg class="w-[17px] h-[17px] shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
              <path stroke-linecap="round" stroke-linejoin="round" d="M4 7.5A2.5 2.5 0 016.5 5h11A2.5 2.5 0 0120 7.5v9a2.5 2.5 0 01-2.5 2.5h-11A2.5 2.5 0 014 16.5v-9z" />
              <path stroke-linecap="round" d="M8 9.5h8" />
            </svg>
            <span>项目</span>
          </span>
          <span
            v-if="loading && projects.length === 0"
            class="w-3 h-3 rounded-full border-[1.5px] border-[#D4D4D8] border-t-[#71717A] animate-spin shrink-0"
            aria-hidden="true"
          ></span>
          <span v-else-if="projects.length > 0" class="text-[12px] text-[#8E8E93] tabular-nums">
            {{ projects.length }}
          </span>
        </button>

        <button
          type="button"
          class="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-xl text-[14px] transition whitespace-nowrap"
          :class="
            activeNav === 'schedules'
              ? 'bg-[#E9E9EC] text-[#171717] font-medium'
              : 'text-[#3F3F46] hover:bg-[#EFEFF2] hover:text-[#171717]'
          "
          @click="onNavClick('schedules')"
        >
          <svg class="w-[17px] h-[17px] shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
            <circle cx="12" cy="12" r="9" />
            <path stroke-linecap="round" stroke-linejoin="round" d="M12 7v5l3.2 2" />
          </svg>
          <span>定时任务</span>
        </button>
      </nav>

      <!-- Recent Projects Section -->
      <div class="space-y-1.5">
        <div class="px-2.5 flex items-center justify-between gap-2 text-[12px] font-medium text-[#8E8E93]">
          <span>最近</span>
          <span
            v-if="loading && projects.length > 0"
            class="inline-flex items-center gap-1 text-[11px] font-normal text-[#A1A1AA]"
            role="status"
            aria-live="polite"
          >
            <span
              class="w-2.5 h-2.5 rounded-full border-[1.5px] border-[#D4D4D8] border-t-[#71717A] animate-spin shrink-0"
              aria-hidden="true"
            ></span>
            <span>刷新中</span>
          </span>
        </div>

        <div
          v-if="loading && projects.length === 0"
          role="status"
          aria-live="polite"
          data-testid="sidebar-recent-loading"
          class="px-2.5 py-1 space-y-2"
        >
          <div class="flex items-center gap-2 text-[12.5px] text-[#71717A]">
            <span
              class="w-3.5 h-3.5 rounded-full border-[1.75px] border-[#D4D4D8] border-t-[#52525B] animate-spin shrink-0"
              aria-hidden="true"
            ></span>
            <span>正在加载项目…</span>
          </div>
          <div class="space-y-1.5 pt-0.5" aria-hidden="true">
            <div class="h-6 w-[84%] rounded-lg atoms-shimmer"></div>
            <div class="h-6 w-[68%] rounded-lg atoms-shimmer"></div>
            <div class="h-6 w-[90%] rounded-lg atoms-shimmer"></div>
            <div class="h-6 w-[58%] rounded-lg atoms-shimmer"></div>
          </div>
        </div>

        <div
          v-else-if="projects.length === 0"
          data-testid="sidebar-recent-empty"
          class="px-2.5 py-1 text-[13px] text-[#A1A1AA]"
        >
          暂无最近项目
        </div>

        <ul
          v-else
          class="space-y-0.5 transition-opacity duration-150"
          :class="loading ? 'opacity-65' : 'opacity-100'"
        >
          <li
            v-for="p in projects.slice(0, 10)"
            :key="p.id"
            class="group/item relative flex items-center rounded-xl transition"
            :class="
              menuProjectId === p.id || hoveredProjectId === p.id
                ? 'bg-[#EAEAEF]'
                : 'hover:bg-[#EAEAEF]'
            "
            @mouseenter="onProjectMouseEnter(p, $event)"
            @mouseleave="scheduleHideHoverPreview"
          >
            <button
              type="button"
              class="flex-1 min-w-0 text-left pl-2.5 pr-1 py-1.5 text-[13px] text-[#27272A] group-hover/item:text-[#171717] transition truncate flex items-center gap-1.5"
              @click="openProject(p)"
            >
              <span
                v-if="p.auto_title || projectTitles.isGenerating(p.id)"
                class="inline-flex items-center gap-1.5 min-w-0 text-[#71717A]"
              >
                <span class="w-1.5 h-1.5 rounded-full bg-[#6393F8] animate-pulse shrink-0" aria-hidden="true"></span>
                <span class="truncate">AI 生成标题中…</span>
              </span>
              <span v-else class="truncate">{{ p.name }}</span>
              <svg
                v-if="p.favorited"
                class="w-3 h-3 text-[#D97706] shrink-0"
                viewBox="0 0 24 24"
                fill="currentColor"
                aria-label="已收藏"
              >
                <path d="M12 2.75l2.92 5.92 6.53.95-4.72 4.6 1.11 6.5L12 17.65l-5.84 3.07 1.11-6.5-4.72-4.6 6.53-.95L12 2.75z" />
              </svg>
            </button>

            <button
              type="button"
              data-testid="sidebar-project-more"
              :aria-label="`更多操作：${p.name}`"
              aria-haspopup="menu"
              :aria-expanded="menuProjectId === p.id"
              class="mr-1 h-6 w-6 rounded-lg flex items-center justify-center shrink-0 transition cursor-pointer"
              :class="
                menuProjectId === p.id
                  ? 'opacity-100 bg-[#DCDCE2] text-[#171717]'
                  : 'opacity-0 group-hover/item:opacity-100 group-focus-within/item:opacity-100 focus:opacity-100 text-[#52525B] hover:text-[#171717] hover:bg-[#DCDCE2]'
              "
              @click="toggleProjectMenu(p, $event)"
            >
              <svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <circle cx="5.5" cy="12" r="1.75" />
                <circle cx="12" cy="12" r="1.75" />
                <circle cx="18.5" cy="12" r="1.75" />
              </svg>
            </button>
          </li>
          <li v-if="projects.length > 10">
            <button
              type="button"
              class="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-xl text-[13px] text-[#71717A] hover:bg-[#EFEFF2] hover:text-[#171717] transition"
              :aria-label="`查看全部 ${projects.length} 个项目`"
              :title="`还有 ${projects.length - 10} 个项目，点击查看全部`"
              @click="onNavClick('projects')"
            >
              <span class="tracking-widest font-medium leading-none">···</span>
              <span class="text-[11.5px] text-[#8E8E93] tabular-nums">
                还有 {{ projects.length - 10 }} 个
              </span>
            </button>
          </li>
        </ul>
      </div>
    </div>

    <!-- Bottom API & Key Card -->
    <div class="px-3 pt-2 pb-3 space-y-2.5 border-t border-[#EBEBEF]/70">
      <button
        type="button"
        class="w-full flex items-center justify-between gap-2.5 p-3 rounded-2xl bg-white border border-[#E6E6EA] hover:border-[#D4D4D8] shadow-[0_1px_4px_rgba(0,0,0,0.03)] transition text-left"
        @click="byok.openModal()"
      >
        <div class="flex items-center gap-2.5 min-w-0">
          <span
            class="w-8 h-8 rounded-xl flex items-center justify-center shrink-0"
            :class="byok.configured || byok.envConfigured ? 'bg-[#ECFDF5] text-[#15803D]' : 'bg-[#F4F4F5] text-[#27272A]'"
          >
            <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
              <path stroke-linecap="round" stroke-linejoin="round" d="M15 7a4 4 0 11-7.54 1.88L3 13.34V17h3.66l1.34-1.34V14h1.66l1.52-1.52A4 4 0 0115 7z" />
            </svg>
          </span>
          <div class="min-w-0">
            <div class="text-[13px] font-semibold text-[#171717] truncate">
              {{
                byok.configured
                  ? "自定义 API 已就绪"
                  : byok.envConfigured
                    ? "服务端 .env 已配置"
                    : "配置 API 与 Key"
              }}
            </div>
            <div class="text-[11px] text-[#71717A] truncate mt-0.5">
              {{
                byok.configured
                  ? `${byok.hostLabel} · ${byok.maskedKey}`
                  : byok.envConfigured
                    ? `${byok.effectiveHostLabel} · ••••••••`
                    : "无需登录，填 Key 即刻构建"
              }}
            </div>
          </div>
        </div>
        <svg class="w-4 h-4 text-[#A1A1AA] shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
          <path stroke-linecap="round" stroke-linejoin="round" d="M9 6l6 6-6 6" />
        </svg>
      </button>

      <!-- Bottom utility row -->
      <div class="flex items-center justify-between px-1">
        <div class="text-[12px] text-[#71717A] truncate">
          <template v-if="byok.configured">
            <span class="text-[#15803D] font-medium">BYOK 已配置</span>
          </template>
          <template v-else-if="byok.envConfigured">
            <span class="text-[#15803D] font-medium">使用 .env 默认</span>
          </template>
          <template v-else-if="gateway?.reachable">
            <span>服务端网关可用</span>
          </template>
          <template v-else>
            <span>等待配置 API</span>
          </template>
        </div>

        <div class="flex items-center gap-1">
          <button
            type="button"
            aria-label="打开 API 与 Key 设置"
            title="API 与 Key 设置"
            class="h-8 w-8 rounded-lg flex items-center justify-center text-[#52525B] hover:text-[#171717] hover:bg-[#EAEAEF] transition"
            @click="byok.openModal()"
          >
            <svg class="w-[17px] h-[17px]" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75">
              <polygon points="12 2 20 6.5 20 17.5 12 22 4 17.5 4 6.5 12 2" stroke-linejoin="round" />
              <circle cx="12" cy="12" r="3" />
            </svg>
          </button>
          <button
            type="button"
            aria-label="刷新项目列表"
            title="刷新项目列表"
            :disabled="loading"
            class="h-8 w-8 rounded-lg flex items-center justify-center text-[#52525B] hover:text-[#171717] hover:bg-[#EAEAEF] disabled:opacity-60 transition"
            @click="emit('refresh')"
          >
            <svg
              class="w-[16px] h-[16px]"
              :class="loading ? 'animate-spin' : ''"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="1.75"
            >
              <path stroke-linecap="round" stroke-linejoin="round" d="M21 12a9 9 0 11-2.64-6.36L21 8" />
              <path stroke-linecap="round" stroke-linejoin="round" d="M21 3v5h-5" />
            </svg>
          </button>
        </div>
      </div>
    </div>
    <!-- Hover Project Preview Popover (floats outside sidebar, never clipped) -->
    <Teleport to="body">
      <div
        v-if="hoveredProject"
        data-testid="sidebar-hover-preview"
        role="button"
        tabindex="-1"
        class="fixed z-50 w-[336px] rounded-[18px] bg-white border border-[#E6E6EA] shadow-[0_14px_36px_rgba(0,0,0,0.12)] p-2.5 cursor-pointer transition-opacity duration-150"
        :style="{ left: `${previewPos.left}px`, top: `${previewPos.top}px` }"
        @mouseenter="onPreviewCardEnter"
        @mouseleave="scheduleHideHoverPreview"
        @click="openProject(hoveredProject)"
      >
        <div class="rounded-[12px] overflow-hidden border border-[#F1F1F4]">
          <ProjectThumbnail :project="hoveredProject">
            <span
              v-if="hoveredProject.mode === 'slides'"
              class="absolute top-2.5 left-2.5 z-10 px-2 py-0.5 rounded-md bg-white/88 backdrop-blur-xs text-[11px] font-medium text-[#52525B]"
            >
              幻灯片
            </span>
          </ProjectThumbnail>
        </div>
        <div class="px-1 pt-2.5 pb-1 flex items-center justify-between gap-2">
          <div class="text-[14px] font-semibold text-[#171717] truncate">
            {{ hoveredProject.name }}
          </div>
          <svg
            v-if="hoveredProject.favorited"
            class="w-3.5 h-3.5 text-[#D97706] shrink-0"
            viewBox="0 0 24 24"
            fill="currentColor"
            aria-hidden="true"
          >
            <path d="M12 2.75l2.92 5.92 6.53.95-4.72 4.6 1.11 6.5L12 17.65l-5.84 3.07 1.11-6.5-4.72-4.6 6.53-.95L12 2.75z" />
          </svg>
        </div>
      </div>

      <!-- Three-Dots Project Context Menu -->
      <div
        v-if="menuProject"
        ref="menuEl"
        role="menu"
        data-testid="sidebar-project-menu"
        class="fixed z-50 w-[184px] rounded-2xl bg-white border border-[#E6E6EA] shadow-[0_14px_36px_rgba(0,0,0,0.12)] p-1.5"
        :style="{ left: `${menuPos.left}px`, top: `${menuPos.top}px` }"
        @click.stop
      >
        <button
          type="button"
          role="menuitem"
          class="w-full flex items-center gap-2.5 px-3 py-2 rounded-xl text-[13.5px] text-[#171717] hover:bg-[#F4F4F5] transition text-left cursor-pointer"
          @click="onMenuToggleFavorite(menuProject)"
        >
          <svg
            class="w-4 h-4 shrink-0"
            :class="menuProject.favorited ? 'text-[#D97706]' : 'text-[#52525B]'"
            viewBox="0 0 24 24"
            :fill="menuProject.favorited ? 'currentColor' : 'none'"
            stroke="currentColor"
            stroke-width="1.8"
            aria-hidden="true"
          >
            <path
              stroke-linecap="round"
              stroke-linejoin="round"
              d="M12 3.2l2.68 5.43 6 .87-4.34 4.23 1.02 5.97L12 16.88l-5.36 2.82 1.02-5.97L3.32 9.5l6-.87L12 3.2z"
            />
          </svg>
          <span>{{ menuProject.favorited ? "取消收藏" : "收藏" }}</span>
        </button>

        <button
          type="button"
          role="menuitem"
          class="w-full flex items-center gap-2.5 px-3 py-2 rounded-xl text-[13.5px] text-[#171717] hover:bg-[#F4F4F5] transition text-left cursor-pointer"
          @click="onMenuRename(menuProject)"
        >
          <svg
            class="w-4 h-4 text-[#52525B] shrink-0"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="1.8"
            aria-hidden="true"
          >
            <path
              stroke-linecap="round"
              stroke-linejoin="round"
              d="M16.86 3.49a2.1 2.1 0 112.97 2.97L8.2 18.1 4 19.5l1.4-4.2L16.86 3.49z"
            />
          </svg>
          <span>重命名</span>
        </button>

        <div class="my-1 border-t border-[#F1F1F4]"></div>

        <button
          type="button"
          role="menuitem"
          class="w-full flex items-center gap-2.5 px-3 py-2 rounded-xl text-[13.5px] text-[#171717] hover:bg-[#F4F4F5] transition text-left cursor-pointer"
          @click="openProject(menuProject)"
        >
          <svg
            class="w-4 h-4 text-[#52525B] shrink-0"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="1.8"
            aria-hidden="true"
          >
            <path stroke-linecap="round" stroke-linejoin="round" d="M14 5h5v5M10 14L19 5M19 13v5a1.5 1.5 0 01-1.5 1.5h-11A1.5 1.5 0 015 18V7.5A1.5 1.5 0 016.5 6H11" />
          </svg>
          <span>打开项目</span>
        </button>

        <a
          role="menuitem"
          :href="`/api/projects/${menuProject.id}/export`"
          download
          class="w-full flex items-center gap-2.5 px-3 py-2 rounded-xl text-[13.5px] text-[#171717] hover:bg-[#F4F4F5] transition text-left"
          @click="closeProjectMenu"
        >
          <svg
            class="w-4 h-4 text-[#52525B] shrink-0"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="1.8"
            aria-hidden="true"
          >
            <path stroke-linecap="round" stroke-linejoin="round" d="M12 4v11m0 0l-4-4m4 4l4-4M4 18.5h16" />
          </svg>
          <span>导出 ZIP</span>
        </a>

        <div class="my-1 border-t border-[#F1F1F4]"></div>

        <button
          type="button"
          role="menuitem"
          class="w-full flex items-center gap-2.5 px-3 py-2 rounded-xl text-[13.5px] text-[#DC2626] hover:bg-[#FEF2F2] transition text-left cursor-pointer"
          @click="onMenuDelete(menuProject)"
        >
          <svg
            class="w-4 h-4 shrink-0"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="1.8"
            aria-hidden="true"
          >
            <path
              stroke-linecap="round"
              stroke-linejoin="round"
              d="M4 7h16M9.5 4h5M6.5 7l.9 12.2a1.5 1.5 0 001.5 1.3h6.2a1.5 1.5 0 001.5-1.3L17.5 7M10 11v5.5M14 11v5.5"
            />
          </svg>
          <span>删除</span>
        </button>
      </div>
    </Teleport>
  </aside>
</template>
