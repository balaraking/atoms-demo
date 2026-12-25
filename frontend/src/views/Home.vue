<script setup lang="ts">
import { computed, nextTick, onMounted, ref } from "vue";
import { useRoute, useRouter } from "vue-router";

import { ApiError, getHealth, listModels, listProjects, setProjectFavorite } from "../api";
import agentAvatarsImg from "../assets/agent-avatars.png";
import ApiConfigModal from "../components/ApiConfigModal.vue";
import DiscoverDetailView from "../components/DiscoverDetailView.vue";
import GamesHomeView from "../components/GamesHomeView.vue";
import ProjectGrid from "../components/ProjectGrid.vue";
import ProjectsView from "../components/ProjectsView.vue";
import PromptComposer from "../components/PromptComposer.vue";
import ScheduledTasksView from "../components/ScheduledTasksView.vue";
import Sidebar, { type SidebarNavKey } from "../components/Sidebar.vue";
import SlidesHomeView from "../components/SlidesHomeView.vue";
import { DISCOVER_ITEMS, findDiscoverItem, type DiscoverItem } from "../data/discover";
import { SHOWCASE_TEMPLATES, type ShowcaseTemplate } from "../data/templates";
import type { GatewayStatus, Project } from "../types";

const route = useRoute();
const router = useRouter();

const projects = ref<Project[]>([]);
const models = ref<string[]>([]);
const loading = ref(true);
const error = ref("");
const favoriteError = ref("");
const gateway = ref<GatewayStatus | null>(null);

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

async function refresh() {
  loading.value = true;
  error.value = "";
  try {
    projects.value = await listProjects();
  } catch (e) {
    // 前端独立预览未连后端时静默降级为空列表，保留清晰样式展示
    projects.value = [];
    error.value = e instanceof ApiError ? `后端暂未连接（${e.status}）` : "";
  } finally {
    loading.value = false;
  }
}

async function refreshGateway() {
  try {
    const health = await getHealth();
    gateway.value = health.gateway;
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

onMounted(() => {
  void refresh();
  void refreshGateway();
  void refreshModels();
});
</script>

<template>
  <div class="h-screen w-full flex overflow-hidden bg-[#FAFAFA] text-[#171717]">
    <!-- Desktop Sidebar -->
    <div v-if="!sidebarCollapsed" class="hidden md:flex h-full shrink-0">
      <Sidebar
        :active-nav="activeNav"
        :projects="projects"
        :gateway="gateway"
        @collapse="sidebarCollapsed = true"
        @navigate="handleNavigate"
        @refresh="refresh"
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
        :gateway="gateway"
        :mobile-open="true"
        @close-mobile="mobileDrawerOpen = false"
        @navigate="handleNavigate"
        @refresh="refresh"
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
        @created="refresh"
        @exit-slides="exitSlidesPage"
      />

      <!-- Dedicated Light-Themed Games Landing View with Playable Breakout (/games) -->
      <GamesHomeView
        v-else-if="isGamesPage"
        :models="models"
        @created="refresh"
        @exit-games="exitGamesPage"
      />

      <!-- Discover Detail & Clone View (/discover/:id) -->
      <DiscoverDetailView
        v-else-if="activeDiscoverItem"
        :item="activeDiscoverItem"
        :models="models"
        @back="exitDiscoverDetail"
        @cloned="refresh"
      />

      <!-- Dedicated Historical Projects View -->
      <ProjectsView
        v-else-if="activeNav === 'projects'"
        :projects="projects"
        :loading="loading"
        :error="error"
        :favorite-error="favoriteError"
        @refresh="refresh"
        @go-home="handleNavigate('home')"
        @toggle-favorite="handleToggleFavorite"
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
          <!-- Agent Team Avatars Row -->
          <div class="mb-5 flex items-center justify-center">
            <img
              :src="agentAvatarsImg"
              alt="Atoms 智能体团队头像"
              class="h-[46px] sm:h-[58px] w-auto max-w-full object-contain select-none pointer-events-none"
              draggable="false"
            />
          </div>

          <!-- Reference Headline -->
          <h1
            class="text-[24px] sm:text-[36px] font-semibold tracking-[-0.025em] text-[#171717] text-center leading-[1.3] mb-7"
            style="text-wrap: balance"
          >
            <span class="inline-block">输入想法，产出产品。</span><span class="inline-block">开始构建吧。</span>
          </h1>

          <!-- Signature Composer Card + Starter Chips -->
          <PromptComposer
            ref="composerRef"
            :models="models"
            @created="refresh"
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
                <span v-if="projects.length > 0" class="ml-1 text-[11px] text-[#8E8E93] tabular-nums">{{ projects.length }}</span>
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
                <img
                  :src="item.coverImage"
                  :alt="item.title"
                  class="w-full h-full object-cover group-hover:scale-[1.02] transition duration-300"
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
            <div v-if="loading" class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
              <div v-for="i in 3" :key="i" class="rounded-[16px] border border-[#EAEAEE] bg-white overflow-hidden animate-pulse">
                <div class="aspect-[16/10] bg-[#F4F4F5]"></div>
                <div class="px-4 py-3.5 space-y-2">
                  <div class="h-4 w-2/3 rounded bg-[#ECECEF]"></div>
                  <div class="h-3 w-1/3 rounded bg-[#F4F4F5]"></div>
                </div>
              </div>
            </div>
            <div v-else>
              <p v-if="error" class="mb-3 text-[12px] text-[#71717A]">
                {{ error }}（当前为纯前端预览模式）
              </p>
              <ProjectGrid :projects="visibleProjects" @toggle-favorite="handleToggleFavorite" />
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
                <img
                  :src="tpl.image"
                  :alt="tpl.title"
                  class="w-full h-full object-cover group-hover:scale-[1.02] transition duration-300"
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
  </div>
</template>
