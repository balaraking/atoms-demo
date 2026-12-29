<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";

import {
  ApiError,
  deleteProject,
  getHealth,
  listModels,
  listProjects,
  renameProject,
  setProjectFavorite,
} from "../api";
import AgentAvatarRow from "../components/AgentAvatarRow.vue";
import ApiConfigModal from "../components/ApiConfigModal.vue";
import DiscoverDetailView from "../components/DiscoverDetailView.vue";
import GamesHomeView from "../components/GamesHomeView.vue";
import ProjectGrid from "../components/ProjectGrid.vue";
import ProjectsView from "../components/ProjectsView.vue";
import PromptComposer from "../components/PromptComposer.vue";
import ScheduledTasksView from "../components/ScheduledTasksView.vue";
import ShimmerImage from "../components/ShimmerImage.vue";
import Sidebar, { type SidebarNavKey } from "../components/Sidebar.vue";
import SlidesHomeView from "../components/SlidesHomeView.vue";
import TypeCycleHeadline from "../components/TypeCycleHeadline.vue";
import WorkspaceCreateModal from "../components/WorkspaceCreateModal.vue";
import { DISCOVER_ITEMS, findDiscoverItem, type DiscoverItem } from "../data/discover";
import { SHOWCASE_TEMPLATES, type ShowcaseTemplate } from "../data/templates";
import { useByokStore } from "../stores/byok";
import { useProjectTitlesStore } from "../stores/projectTitles";
import { useWorkspaceStore } from "../stores/workspace";
import type { GatewayStatus, Project } from "../types";

const byok = useByokStore();
const projectTitles = useProjectTitlesStore();
const workspace = useWorkspaceStore();

const route = useRoute();
const router = useRouter();

const projects = ref<Project[]>([]);
const models = ref<string[]>([]);
const loading = ref(true);
const error = ref("");
const favoriteError = ref("");
const gateway = ref<GatewayStatus | null>(null);

const renameModalProject = ref<Project | null>(null);
const renameDraft = ref("");
const renameBusy = ref(false);
const renameError = ref("");
const renameInputEl = ref<HTMLInputElement | null>(null);

const deleteModalProject = ref<Project | null>(null);
const deleteBusy = ref(false);
const deleteError = ref("");

const sidebarCollapsed = ref(false);
const mobileDrawerOpen = ref(false);
const activeNav = ref<SidebarNavKey>("home");
const showcaseTab = ref<"discover" | "projects" | "templates">("discover");
const showAll = ref(false);

const composerRef = ref<InstanceType<typeof PromptComposer> | null>(null);
const showcaseEl = ref<HTMLElement | null>(null);
const mainScrollEl = ref<HTMLElement | null>(null);

const isSlidesPage = computed(() => route.name === "slides-home");
const isGamesPage = computed(() => route.name === "games-home");
const activeDiscoverItem = computed<DiscoverItem | null>(() =>
  route.name === "discover-detail" ? findDiscoverItem(String(route.params.id || "")) : null,
);

const visibleProjects = computed(() =>
  showAll.value ? projects.value : projects.value.slice(0, 6),
);

const visibleTemplates = computed(() =>
  showAll.value ? SHOWCASE_TEMPLATES : SHOWCASE_TEMPLATES.slice(0, 6),
);

let autoTitlePollTimer: ReturnType<typeof setTimeout> | null = null;
let autoTitlePollAttempts = 0;

function stopAutoTitlePoll() {
  if (autoTitlePollTimer) {
    clearTimeout(autoTitlePollTimer);
    autoTitlePollTimer = null;
  }
}

function mergeResolvedTitles(list: Project[]): Project[] {
  return list.map((p) => {
    const synced = projectTitles.titleOf(p.id);
    if (p.auto_title && synced) {
      return { ...p, name: synced, auto_title: false };
    }
    return p;
  });
}

function scheduleAutoTitlePollIfNeeded() {
  stopAutoTitlePoll();
  const hasPending = projects.value.some((p) => p.auto_title || projectTitles.isGenerating(p.id));
  if (!hasPending || autoTitlePollAttempts >= 8) {
    autoTitlePollAttempts = 0;
    return;
  }
  autoTitlePollTimer = setTimeout(async () => {
    autoTitlePollTimer = null;
    autoTitlePollAttempts += 1;
    try {
      const latest = await listProjects(workspace.activeId);
      projects.value = mergeResolvedTitles(latest);
      for (const p of projects.value) {
        if (!p.auto_title && p.name) {
          projectTitles.applyTitleUpdate(p.id, p.name);
        }
      }
    } catch {
      /* 静默跳过单次轮询失败 */
    }
    scheduleAutoTitlePollIfNeeded();
  }, 1500);
}

async function refresh() {
  loading.value = true;
  error.value = "";
  try {
    projects.value = mergeResolvedTitles(await listProjects(workspace.activeId));
    autoTitlePollAttempts = 0;
    scheduleAutoTitlePollIfNeeded();
  } catch (e) {
    // 前端独立预览未连后端时静默降级为空列表，保留清晰样式展示
    projects.value = [];
    error.value = e instanceof ApiError ? `后端暂未连接（${e.status}）` : "";
  } finally {
    loading.value = false;
  }
}

async function refreshAll() {
  loading.value = true;
  try {
    await workspace.load();
  } finally {
    await refresh();
  }
}

async function refreshGateway() {
  try {
    const health = await getHealth();
    gateway.value = health.gateway;
    byok.setEnvConfig(health.env_config ?? null);
  } catch {
    gateway.value = null;
  }
}

async function refreshModels() {
  try {
    models.value = (await listModels()).models;
  } catch {
    models.value = [];
  }
}

async function handleToggleFavorite(projectId: string, nextFavorited: boolean) {
  favoriteError.value = "";
  const prev = projects.value.find((p) => p.id === projectId)?.favorited;
  projects.value = projects.value.map((p) =>
    p.id === projectId ? { ...p, favorited: nextFavorited } : p,
  );
  try {
    const updated = await setProjectFavorite(projectId, nextFavorited);
    projects.value = projects.value.map((p) => (p.id === projectId ? updated : p));
  } catch (e) {
    projects.value = projects.value.map((p) =>
      p.id === projectId ? { ...p, favorited: Boolean(prev) } : p,
    );
    favoriteError.value =
      e instanceof ApiError
        ? `保存收藏状态失败（${e.status}），请确认后端服务已启动`
        : "无法连接服务端保存收藏状态，请稍后重试";
  }
}

function openRenameModal(p: Project) {
  renameModalProject.value = p;
  renameDraft.value = p.name;
  renameError.value = "";
  void nextTick(() => renameInputEl.value?.focus());
}

async function submitRenameProject() {
  const target = renameModalProject.value;
  const nextName = renameDraft.value.trim();
  if (!target || renameBusy.value) return;
  if (!nextName) {
    renameError.value = "项目名称不能为空";
    return;
  }
  renameBusy.value = true;
  renameError.value = "";
  try {
    const updated = await renameProject(target.id, nextName);
    projects.value = projects.value.map((p) => (p.id === target.id ? updated : p));
    projectTitles.applyTitleUpdate(target.id, updated.name);
    renameModalProject.value = null;
  } catch (e) {
    renameError.value = e instanceof ApiError ? `重命名失败（${e.status}）` : "无法连接服务端";
  } finally {
    renameBusy.value = false;
  }
}

function openDeleteModal(p: Project) {
  deleteModalProject.value = p;
  deleteError.value = "";
}

async function confirmDeleteProject() {
  const target = deleteModalProject.value;
  if (!target || deleteBusy.value) return;
  deleteBusy.value = true;
  deleteError.value = "";
  try {
    await deleteProject(target.id);
    projects.value = projects.value.filter((p) => p.id !== target.id);
    deleteModalProject.value = null;
    void workspace.load();
  } catch (e) {
    deleteError.value = e instanceof ApiError ? `删除失败（${e.status}）` : "无法连接服务端";
  } finally {
    deleteBusy.value = false;
  }
}

function openSlidesPage() {
  activeNav.value = "home";
  router.push({ name: "slides-home" });
  mainScrollEl.value?.scrollTo({ top: 0 });
}

function exitSlidesPage() {
  activeNav.value = "home";
  router.push({ name: "home" });
  nextTick(() => {
    mainScrollEl.value?.scrollTo({ top: 0 });
    composerRef.value?.focusInput();
  });
}

function openGamesPage() {
  activeNav.value = "home";
  router.push({ name: "games-home" });
  mainScrollEl.value?.scrollTo({ top: 0 });
}

function exitGamesPage() {
  activeNav.value = "home";
  router.push({ name: "home" });
  nextTick(() => {
    mainScrollEl.value?.scrollTo({ top: 0 });
    composerRef.value?.focusInput();
  });
}

function openDiscoverDetail(item: DiscoverItem) {
  activeNav.value = "home";
  router.push({ name: "discover-detail", params: { id: item.id } });
  mainScrollEl.value?.scrollTo({ top: 0 });
}

function exitDiscoverDetail() {
  activeNav.value = "home";
  showcaseTab.value = "discover";
  router.push({ name: "home" });
  mainScrollEl.value?.scrollTo({ top: 0 });
}

function handleNavigate(key: SidebarNavKey) {
  activeNav.value = key;
  if (isSlidesPage.value || isGamesPage.value || activeDiscoverItem.value) {
    router.push({ name: "home" });
  }
  if (key === "projects" || key === "schedules") {
    mainScrollEl.value?.scrollTo({ top: 0 });
    return;
  }
  if (key === "home") {
    nextTick(() => {
      mainScrollEl.value?.scrollTo({ top: 0, behavior: "smooth" });
      composerRef.value?.focusInput();
    });
    return;
  }
  showcaseTab.value = "templates";
  showAll.value = true;
  nextTick(() => {
    showcaseEl.value?.scrollIntoView({ behavior: "smooth", block: "start" });
  });
}

function useTemplate(tpl: ShowcaseTemplate) {
  composerRef.value?.applyTemplate(tpl);
  mainScrollEl.value?.scrollTo({ top: 0, behavior: "smooth" });
}

function handleViewAll() {
  if (showcaseTab.value === "projects") {
    handleNavigate("projects");
    return;
  }
  showAll.value = !showAll.value;
}

watch(
  () => workspace.activeId,
  () => {
    projects.value = [];
    void refresh();
  },
);

watch(
  () => projectTitles.version,
  () => {
    if (projects.value.length === 0) return;
    let changed = false;
    const next = projects.value.map((p) => {
      const synced = projectTitles.titleOf(p.id);
      if (synced && (p.name !== synced || p.auto_title)) {
        changed = true;
        return { ...p, name: synced, auto_title: false };
      }
      return p;
    });
    if (changed) {
      projects.value = next;
      scheduleAutoTitlePollIfNeeded();
    }
  },
);

onMounted(() => {
  void refreshAll();
  void refreshGateway();
  void refreshModels();
});

onBeforeUnmount(() => {
  stopAutoTitlePoll();
});
</script>

<template>
  <div class="h-screen w-full flex overflow-hidden bg-[#FAFAFA] text-[#171717]">
    <!-- Desktop Sidebar -->
    <div v-if="!sidebarCollapsed" class="hidden md:flex h-full shrink-0">
      <Sidebar
        :active-nav="activeNav"
        :projects="projects"
        :loading="loading"
        :gateway="gateway"
        @collapse="sidebarCollapsed = true"
        @navigate="handleNavigate"
        @refresh="refreshAll"
        @switch-workspace="() => {}"
        @toggle-favorite="handleToggleFavorite"
        @rename-project="openRenameModal"
        @delete-project="openDeleteModal"
      />
    </div>

    <!-- Mobile Slide-Over Sidebar -->
    <div
      v-if="mobileDrawerOpen"
      class="fixed inset-0 z-40 flex md:hidden bg-black/30 backdrop-blur-[1px]"
      @click.self="mobileDrawerOpen = false"
    >
      <Sidebar
        :active-nav="activeNav"
        :projects="projects"
        :loading="loading"
        :gateway="gateway"
        :mobile-open="true"
        @close-mobile="mobileDrawerOpen = false"
        @navigate="handleNavigate"
        @refresh="refreshAll"
        @switch-workspace="() => {}"
        @toggle-favorite="handleToggleFavorite"
        @rename-project="openRenameModal"
        @delete-project="openDeleteModal"
      />
    </div>

    <!-- Main Canvas -->
    <main ref="mainScrollEl" class="flex-1 min-w-0 h-full overflow-y-auto bg-[#FAFAFA] flex flex-col">
      <!-- Compact Top Bar (mobile drawer trigger + desktop reopen sidebar when collapsed) -->
      <header
        class="sticky top-0 z-20 items-center justify-between gap-4 px-4 sm:px-7 py-3 bg-[#FAFAFA]/85 backdrop-blur-sm"
        :class="sidebarCollapsed ? 'flex' : 'flex md:hidden'"
      >
        <div class="flex items-center gap-2">
          <!-- Mobile menu trigger -->
          <button
            type="button"
            aria-label="打开导航菜单"
            class="md:hidden h-8 w-8 rounded-lg flex items-center justify-center text-[#52525B] hover:text-[#171717] hover:bg-[#EFEFF2] transition"
            @click="mobileDrawerOpen = true"
          >
            <svg class="w-5 h-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
              <path stroke-linecap="round" d="M4 7h16M4 12h16M4 17h16" />
            </svg>
          </button>

          <!-- Desktop reopen trigger when sidebar collapsed -->
          <button
            v-if="sidebarCollapsed"
            type="button"
            aria-label="展开侧边栏"
            class="hidden md:inline-flex items-center gap-2 h-8 px-2.5 rounded-lg text-[14px] font-semibold text-[#171717] hover:bg-[#EFEFF2] transition"
            @click="sidebarCollapsed = false"
          >
            <svg class="w-[17px] h-[17px] text-[#52525B]" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75">
              <rect x="3" y="4" width="18" height="16" rx="2.5" />
              <path d="M9 4v16" />
            </svg>
            <span>Atoms</span>
          </button>
        </div>
      </header>

      <!-- Dedicated Light-Themed Slides Landing View (/slides) -->
      <SlidesHomeView
        v-if="isSlidesPage"
        :models="models"
        @created="refreshAll"
        @exit-slides="exitSlidesPage"
      />

      <!-- Dedicated Light-Themed Games Landing View with Playable Breakout (/games) -->
      <GamesHomeView
        v-else-if="isGamesPage"
        :models="models"
        @created="refreshAll"
        @exit-games="exitGamesPage"
      />

      <!-- Discover Detail & Clone View (/discover/:id) -->
      <DiscoverDetailView
        v-else-if="activeDiscoverItem"
        :item="activeDiscoverItem"
        :models="models"
        @back="exitDiscoverDetail"
        @cloned="refreshAll"
      />

      <!-- Dedicated Historical Projects View -->
      <ProjectsView
        v-else-if="activeNav === 'projects'"
        :projects="projects"
        :loading="loading"
        :error="error"
        :favorite-error="favoriteError"
        @refresh="refreshAll"
        @go-home="handleNavigate('home')"
        @toggle-favorite="handleToggleFavorite"
        @rename-project="openRenameModal"
        @delete-project="openDeleteModal"
      />

      <!-- Dedicated Scheduled Tasks View -->
      <ScheduledTasksView
        v-else-if="activeNav === 'schedules'"
        :projects="projects"
      />

      <!-- Home / Templates Canvas -->
      <template v-else>
        <!-- Centered Hero Section -->
        <section class="w-full max-w-[1060px] mx-auto px-4 sm:px-8 pt-10 sm:pt-20 pb-10 flex flex-col items-center">
          <!-- Interactive Agent Team Avatars Row -->
          <div class="mb-5 flex items-center justify-center relative z-20">
            <AgentAvatarRow />
          </div>

          <!-- Animated Hero Headline (character-by-character fade out & back in) -->
          <TypeCycleHeadline :segments="['输入想法，产出产品。', '开始构建吧。']" />

          <!-- Signature Composer Card + Starter Chips -->
          <PromptComposer
            ref="composerRef"
            :models="models"
            @created="refreshAll"
            @open-slides="openSlidesPage"
            @open-games="openGamesPage"
          />
        </section>

        <!-- Bottom Elevated White Showcase Sheet (mirrors reference 发现 / 项目 / 模板 + 查看全部 >) -->
        <section
          ref="showcaseEl"
          class="mt-auto w-full max-w-[1140px] mx-auto px-3 sm:px-6 pt-4 pb-8"
        >
        <div class="rounded-[24px] bg-white border border-[#ECECEF] shadow-[0_2px_16px_rgba(0,0,0,0.02)] p-5 sm:p-6">
          <!-- Sheet Header -->
          <div class="flex flex-wrap items-center justify-between gap-3 mb-5">
            <div class="inline-flex items-center gap-1 p-1 rounded-xl bg-[#F4F4F5]" role="tablist">
              <button
                type="button"
                role="tab"
                :aria-selected="showcaseTab === 'discover'"
                class="px-3.5 py-1.5 rounded-lg text-[13px] font-medium transition whitespace-nowrap"
                :class="
                  showcaseTab === 'discover'
                    ? 'bg-white text-[#171717] shadow-[0_1px_3px_rgba(0,0,0,0.06)]'
                    : 'text-[#71717A] hover:text-[#171717]'
                "
                @click="showcaseTab = 'discover'"
              >
                发现
              </button>
              <button
                type="button"
                role="tab"
                :aria-selected="showcaseTab === 'projects'"
                class="px-3.5 py-1.5 rounded-lg text-[13px] font-medium transition whitespace-nowrap"
                :class="
                  showcaseTab === 'projects'
                    ? 'bg-white text-[#171717] shadow-[0_1px_3px_rgba(0,0,0,0.06)]'
                    : 'text-[#71717A] hover:text-[#171717]'
                "
                @click="showcaseTab = 'projects'"
              >
                项目
                <span
                  v-if="loading && showcaseTab === 'projects'"
                  class="ml-1 inline-block w-2.5 h-2.5 rounded-full border-[1.5px] border-[#D4D4D8] border-t-[#171717] animate-spin align-middle"
                  aria-hidden="true"
                ></span>
                <span v-else-if="projects.length > 0" class="ml-1 text-[11px] text-[#8E8E93] tabular-nums">{{ projects.length }}</span>
              </button>
              <button
                type="button"
                role="tab"
                :aria-selected="showcaseTab === 'templates'"
                class="px-3.5 py-1.5 rounded-lg text-[13px] font-medium transition whitespace-nowrap"
                :class="
                  showcaseTab === 'templates'
                    ? 'bg-white text-[#171717] shadow-[0_1px_3px_rgba(0,0,0,0.06)]'
                    : 'text-[#71717A] hover:text-[#171717]'
                "
                @click="showcaseTab = 'templates'"
              >
                模板
              </button>
            </div>

            <div class="flex items-center gap-3">
              <button
                v-if="showcaseTab === 'projects'"
                type="button"
                class="text-[13px] text-[#71717A] hover:text-[#171717] transition whitespace-nowrap"
                @click="refresh"
              >
                刷新
              </button>
              <button
                type="button"
                class="inline-flex items-center gap-1 text-[13px] font-medium text-[#27272A] hover:text-[#171717] transition whitespace-nowrap"
                @click="handleViewAll"
              >
                <span>查看全部</span>
                <svg class="w-3.5 h-3.5 text-[#71717A]" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                  <path stroke-linecap="round" stroke-linejoin="round" d="M9 6l6 6-6 6" />
                </svg>
              </button>
            </div>
          </div>

          <!-- Discover Tab: 2 curated items authored by atoms, click to open detail & clone -->
          <div v-if="showcaseTab === 'discover'" class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
            <button
              v-for="item in DISCOVER_ITEMS"
              :key="item.id"
              type="button"
              class="group text-left rounded-[16px] border border-[#EAEAEE] bg-white hover:border-[#CFCFD8] shadow-[0_1px_2px_rgba(0,0,0,0.02)] hover:shadow-[0_8px_24px_rgba(0,0,0,0.05)] transition overflow-hidden flex flex-col cursor-pointer"
              @click="openDiscoverDetail(item)"
            >
              <div class="aspect-[16/10] w-full bg-[#F5F4F0] border-b border-[#F1F1F4] overflow-hidden">
                <ShimmerImage
                  :src="item.coverImage"
                  :alt="item.title"
                  loading="eager"
                  img-class="w-full h-full object-cover group-hover:scale-[1.02]"
                />
              </div>
              <div class="px-4 py-3.5 flex items-center gap-3">
                <span
                  class="w-9 h-9 rounded-full bg-[#3B82F6] text-white text-[15px] font-semibold flex items-center justify-center shrink-0"
                  aria-hidden="true"
                >
                  {{ item.authorInitial }}
                </span>
                <div class="min-w-0 flex-1">
                  <div class="text-[14.5px] font-semibold text-[#171717] truncate group-hover:text-[#2563EB] transition">
                    {{ item.title }}
                  </div>
                  <div class="mt-0.5 flex items-center gap-1.5 text-[12.5px] text-[#71717A]">
                    <span>{{ item.author }}</span>
                    <span aria-hidden="true">·</span>
                    <span class="inline-flex items-center gap-1 tabular-nums">
                      <svg class="w-3.5 h-3.5 text-[#8E8E93]" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true">
                        <path stroke-linecap="round" stroke-linejoin="round" d="M2 12s3.8-6.5 10-6.5S22 12 22 12s-3.8 6.5-10 6.5S2 12 2 12z" />
                        <circle cx="12" cy="12" r="2.6" />
                      </svg>
                      <span>{{ item.views }}</span>
                    </span>
                  </div>
                </div>
              </div>
            </button>
          </div>

          <!-- Projects Tab: User's generated projects with live first-screen artifact thumbnails -->
          <div v-else-if="showcaseTab === 'projects'">
            <div v-if="loading" role="status" aria-live="polite" aria-label="正在加载项目" class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
              <div v-for="i in 3" :key="i" class="rounded-[16px] border border-[#EAEAEE] bg-white overflow-hidden">
                <div class="aspect-[16/10] atoms-shimmer"></div>
                <div class="px-4 py-3.5 space-y-2.5 border-t border-[#F1F1F4]">
                  <div class="h-4 w-2/3 rounded-md atoms-shimmer"></div>
                  <div class="h-3 w-1/3 rounded-md atoms-shimmer"></div>
                </div>
              </div>
            </div>
            <div v-else>
              <p v-if="error" class="mb-3 text-[12px] text-[#71717A]">
                {{ error }}（当前为纯前端预览模式）
              </p>
              <ProjectGrid
                :projects="visibleProjects"
                @toggle-favorite="handleToggleFavorite"
                @rename-project="openRenameModal"
                @delete-project="openDeleteModal"
              />
            </div>
          </div>

          <!-- Templates Tab: Visual website templates, click attaches image + prompt into composer -->
          <div v-else class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
            <button
              v-for="tpl in visibleTemplates"
              :key="tpl.id"
              type="button"
              class="group text-left rounded-[16px] border border-[#EAEAEE] bg-white hover:border-[#CFCFD8] shadow-[0_1px_2px_rgba(0,0,0,0.02)] hover:shadow-[0_8px_24px_rgba(0,0,0,0.05)] transition overflow-hidden flex flex-col cursor-pointer"
              @click="useTemplate(tpl)"
            >
              <div class="aspect-[16/10] w-full bg-[#F5F5F7] border-b border-[#F1F1F4] overflow-hidden">
                <ShimmerImage
                  :src="tpl.image"
                  :alt="tpl.title"
                  loading="lazy"
                  img-class="w-full h-full object-cover group-hover:scale-[1.02]"
                />
              </div>
              <div class="px-4 py-3.5 flex items-center justify-between gap-2">
                <div class="text-[14.5px] font-semibold text-[#171717] truncate group-hover:text-[#2563EB] transition">
                  {{ tpl.title }}
                </div>
                <span class="text-[12px] text-[#8E8E93] opacity-0 group-hover:opacity-100 transition shrink-0">
                  使用模板 →
                </span>
              </div>
            </button>
          </div>
        </div>
      </section>
      </template>
    </main>

    <!-- Global API & Key Configuration Modal -->
    <ApiConfigModal :models="models" />

    <!-- Create Workspace Modal -->
    <WorkspaceCreateModal @created="refresh" />

    <!-- Rename Project Modal -->
    <Teleport to="body">
      <div
        v-if="renameModalProject"
        class="fixed inset-0 z-50 flex items-center justify-center bg-black/35 backdrop-blur-[2px] p-4"
        role="dialog"
        aria-modal="true"
        aria-labelledby="rename-project-title"
        @click.self="renameModalProject = null"
        @keydown.esc="renameModalProject = null"
      >
        <form
          class="w-full max-w-[400px] rounded-[20px] bg-white border border-[#E6E6EA] shadow-[0_20px_60px_rgba(0,0,0,0.12)] p-6 space-y-4"
          @submit.prevent="submitRenameProject"
        >
          <h2 id="rename-project-title" class="text-[16px] font-semibold text-[#171717]">
            重命名项目
          </h2>
          <div>
            <label for="rename-project-input" class="sr-only">项目名称</label>
            <input
              id="rename-project-input"
              ref="renameInputEl"
              v-model="renameDraft"
              type="text"
              maxlength="80"
              placeholder="输入新的项目名称"
              class="w-full h-10 rounded-xl border border-[#E4E4E7] bg-[#FAFAFA] px-3.5 text-[14px] text-[#171717] focus:bg-white focus:border-[#171717] focus:outline-none"
            />
          </div>
          <p v-if="renameError" role="alert" class="text-[12.5px] text-[#DC2626]">
            {{ renameError }}
          </p>
          <div class="flex justify-end gap-2">
            <button
              type="button"
              class="h-9 px-4 rounded-xl text-[13px] font-medium text-[#52525B] hover:bg-[#F4F4F5]"
              @click="renameModalProject = null"
            >
              取消
            </button>
            <button
              type="submit"
              class="h-9 px-4 rounded-xl text-[13px] font-medium bg-[#171717] text-white hover:bg-[#27272A] disabled:opacity-50"
              :disabled="renameBusy || !renameDraft.trim()"
            >
              {{ renameBusy ? "保存中…" : "保存" }}
            </button>
          </div>
        </form>
      </div>
    </Teleport>

    <!-- Delete Project Confirm Modal -->
    <Teleport to="body">
      <div
        v-if="deleteModalProject"
        class="fixed inset-0 z-50 flex items-center justify-center bg-black/35 backdrop-blur-[2px] p-4"
        role="dialog"
        aria-modal="true"
        aria-labelledby="delete-project-title"
        @click.self="deleteModalProject = null"
        @keydown.esc="deleteModalProject = null"
      >
        <div
          class="w-full max-w-[400px] rounded-[20px] bg-white border border-[#E6E6EA] shadow-[0_20px_60px_rgba(0,0,0,0.12)] p-6 space-y-4"
        >
          <div>
            <h2 id="delete-project-title" class="text-[16px] font-semibold text-[#171717]">
              删除项目
            </h2>
            <p class="mt-1.5 text-[13px] text-[#52525B] leading-relaxed">
              确认删除「<strong class="font-medium text-[#171717]">{{ deleteModalProject.name }}</strong>」？这会停止运行中任务，并永久删除项目记录、工作区文件与版本快照。
            </p>
          </div>
          <p v-if="deleteError" role="alert" class="text-[12.5px] text-[#DC2626]">
            {{ deleteError }}
          </p>
          <div class="flex justify-end gap-2">
            <button
              type="button"
              class="h-9 px-4 rounded-xl text-[13px] font-medium text-[#52525B] hover:bg-[#F4F4F5]"
              @click="deleteModalProject = null"
            >
              取消
            </button>
            <button
              type="button"
              class="h-9 px-4 rounded-xl text-[13px] font-medium bg-[#DC2626] text-white hover:bg-[#B91C1C] disabled:opacity-50"
              :disabled="deleteBusy"
              @click="confirmDeleteProject"
            >
              {{ deleteBusy ? "删除中…" : "确认删除" }}
            </button>
          </div>
        </div>
      </div>
    </Teleport>
  </div>
</template>
