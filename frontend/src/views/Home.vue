<script setup lang="ts">
import { computed, onMounted, ref } from "vue";

import { ApiError, getHealth, listModels, listProjects, type BudgetInfo } from "../api";
import ApiConfigModal from "../components/ApiConfigModal.vue";
import ProjectGrid from "../components/ProjectGrid.vue";
import PromptComposer from "../components/PromptComposer.vue";
import Sidebar, { type SidebarNavKey } from "../components/Sidebar.vue";
import { SHOWCASE_TEMPLATES, type ShowcaseTemplate } from "../data/templates";
import { useByokStore } from "../stores/byok";
import { SLIDES_HEADLINE } from "../slides/home";
import type { GatewayStatus, Project } from "../types";

const byok = useByokStore();

const projects = ref<Project[]>([]);
const models = ref<string[]>([]);
const loading = ref(true);
const error = ref("");
const gateway = ref<GatewayStatus | null>(null);
const budget = ref<BudgetInfo | null>(null);

const sidebarCollapsed = ref(false);
const mobileDrawerOpen = ref(false);
const activeNav = ref<SidebarNavKey>("home");
const showcaseTab = ref<"discover" | "projects" | "templates">("discover");
const showAll = ref(false);

const composerRef = ref<InstanceType<typeof PromptComposer> | null>(null);
const slidesActive = ref(false);
const showcaseEl = ref<HTMLElement | null>(null);
const mainScrollEl = ref<HTMLElement | null>(null);

const visibleProjects = computed(() =>
  showAll.value ? projects.value : projects.value.slice(0, 6),
);

const visibleTemplates = computed(() =>
  showAll.value ? SHOWCASE_TEMPLATES : SHOWCASE_TEMPLATES.slice(0, 3),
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
    budget.value = health.budget;
  } catch {
    gateway.value = null;
    budget.value = null;
  }
}

async function refreshModels() {
  try {
    models.value = (await listModels()).models;
  } catch {
    models.value = [];
  }
}

function handleNavigate(key: SidebarNavKey) {
  activeNav.value = key;
  if (key === "home") {
    mainScrollEl.value?.scrollTo({ top: 0, behavior: "smooth" });
    composerRef.value?.focusInput();
    return;
  }
  showcaseTab.value = key === "projects" ? "projects" : "templates";
  showAll.value = true;
  showcaseEl.value?.scrollIntoView({ behavior: "smooth", block: "start" });
}

function useTemplate(tpl: ShowcaseTemplate) {
  composerRef.value?.setPromptText(tpl.prompt, tpl.mode);
  mainScrollEl.value?.scrollTo({ top: 0, behavior: "smooth" });
}

function templateAccentBg(accent: ShowcaseTemplate["accent"]): string {
  const map: Record<ShowcaseTemplate["accent"], string> = {
    blue: "bg-[#F3F6FD]",
    emerald: "bg-[#F2FAF6]",
    amber: "bg-[#FDF8F0]",
    violet: "bg-[#F7F5FD]",
    rose: "bg-[#FDF4F6]",
    slate: "bg-[#F6F6F8]",
  };
  return map[accent];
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
      <!-- Subtle Top Bar (matches reference top-right balance without login/pricing clutter) -->
      <header class="sticky top-0 z-20 flex items-center justify-between gap-4 px-4 sm:px-7 py-3.5 bg-[#FAFAFA]/85 backdrop-blur-sm">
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

        <!-- Top-Right API & Key Action (replaces Pro / Credits) -->
        <div class="flex items-center gap-2.5">
          <button
            type="button"
            class="inline-flex items-center gap-2 h-9 px-3.5 rounded-full bg-white border border-[#E6E6EA] hover:border-[#CFCFD8] text-[13px] font-medium text-[#27272A] shadow-[0_1px_3px_rgba(0,0,0,0.02)] transition whitespace-nowrap"
            @click="byok.openModal()"
          >
            <svg
              class="w-3.5 h-3.5 shrink-0"
              :class="byok.configured ? 'text-[#15803D]' : 'text-[#52525B]'"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
            >
              <path stroke-linecap="round" stroke-linejoin="round" d="M15 7a4 4 0 11-7.54 1.88L3 13.34V17h3.66l1.34-1.34V14h1.66l1.52-1.52A4 4 0 0115 7z" />
            </svg>
            <span v-if="byok.configured" class="max-w-[180px] truncate">
              已配置 · {{ byok.hostLabel }}
            </span>
            <span v-else>配置 API 与 Key</span>
          </button>
        </div>
      </header>

      <!-- Centered Hero Section -->
      <section class="w-full max-w-[1060px] mx-auto px-4 sm:px-8 pt-10 sm:pt-16 pb-10 flex flex-col items-center">
        <!-- Minimalist Atoms Geometric Centerpiece Motif -->
        <div class="mb-5 flex items-center justify-center" aria-hidden="true">
          <svg class="w-[152px] h-[54px]" viewBox="0 0 152 54" fill="none">
            <rect x="49" y="10" width="54" height="34" rx="10" fill="#FFFFFF" stroke="#E4E4E7" stroke-width="1.4" />
            <circle cx="66" cy="27" r="6.5" fill="#171717" />
            <circle cx="80.5" cy="22" r="3.2" fill="#2563EB" />
            <circle cx="84.5" cy="31.5" r="4.2" fill="#E4E4E7" />
            <path d="M22 27h19M111 27h19" stroke="#E4E4E7" stroke-width="1.4" stroke-linecap="round" stroke-dasharray="3 4" />
            <rect x="10" y="21" width="12" height="12" rx="4" fill="#FFFFFF" stroke="#E4E4E7" stroke-width="1.3" />
            <rect x="130" y="21" width="12" height="12" rx="4" fill="#FFFFFF" stroke="#E4E4E7" stroke-width="1.3" />
          </svg>
        </div>

        <!-- Reference Headline -->
        <h1
          class="text-[24px] sm:text-[36px] font-semibold tracking-[-0.025em] text-[#171717] text-center leading-[1.3] mb-7"
          style="text-wrap: balance"
        >
          <span v-if="slidesActive" class="inline-block">{{ SLIDES_HEADLINE }}</span>
          <template v-else>
            <span class="inline-block">输入想法，产出产品。</span><span class="inline-block">开始构建吧。</span>
          </template>
        </h1>

        <!-- Signature Composer Card + Sub-Bar + Starter Chips -->
        <PromptComposer
          ref="composerRef"
          :models="models"
          :gateway="gateway"
          :budget="budget"
          @created="refresh"
          @slides="slidesActive = $event"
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
                type="button"
                class="text-[13px] text-[#71717A] hover:text-[#171717] transition whitespace-nowrap"
                @click="refresh"
              >
                刷新
              </button>
              <button
                type="button"
                class="inline-flex items-center gap-1 text-[13px] font-medium text-[#27272A] hover:text-[#171717] transition whitespace-nowrap"
                @click="showAll = !showAll"
              >
                <span>{{ showAll ? "收起" : "查看全部" }}</span>
                <svg class="w-3.5 h-3.5 text-[#71717A]" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                  <path stroke-linecap="round" stroke-linejoin="round" d="M9 6l6 6-6 6" />
                </svg>
              </button>
            </div>
          </div>

          <!-- Discover Tab: Existing projects (if any) + starter inspiration cards -->
          <div v-if="showcaseTab === 'discover'" class="space-y-6">
            <div v-if="!loading && projects.length > 0">
              <ProjectGrid :projects="visibleProjects" />
            </div>

            <div>
              <div v-if="projects.length > 0" class="text-[13px] font-medium text-[#71717A] mb-3">精选模板灵感</div>
              <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                <button
                  v-for="tpl in visibleTemplates"
                  :key="tpl.id"
                  type="button"
                  class="group text-left rounded-2xl border border-[#ECECEF] bg-white hover:border-[#CFCFD8] hover:shadow-[0_6px_24px_rgba(0,0,0,0.04)] transition overflow-hidden flex flex-col"
                  @click="useTemplate(tpl)"
                >
                  <div
                    class="h-[116px] w-full border-b border-[#F1F1F4] px-4 pt-3.5 pb-3 flex flex-col justify-between"
                    :class="templateAccentBg(tpl.accent)"
                  >
                    <div class="flex items-center justify-between">
                      <span class="text-[11px] font-medium text-[#52525B]">{{ tpl.category }}</span>
                      <span class="text-[11px] text-[#8E8E93]">{{ tpl.mode === "team" ? "Team" : "Engineer" }}</span>
                    </div>
                    <div class="rounded-lg bg-white/95 border border-[#EBEBEF] p-2.5 shadow-[0_1px_2px_rgba(0,0,0,0.02)]">
                      <div class="h-2 w-1/2 rounded bg-[#E4E4E7]"></div>
                      <div class="mt-2 h-2 w-4/5 rounded bg-[#F1F1F4]"></div>
                      <div class="mt-1.5 h-2 w-3/5 rounded bg-[#F1F1F4]"></div>
                    </div>
                  </div>
                  <div class="p-4 flex-1 flex flex-col justify-between gap-2">
                    <div>
                      <div class="text-[14px] font-semibold text-[#171717] group-hover:text-[#2563EB] transition">
                        {{ tpl.title }}
                      </div>
                      <p class="mt-1 text-[12px] leading-relaxed text-[#71717A] line-clamp-2">
                        {{ tpl.description }}
                      </p>
                    </div>
                    <div class="text-[12px] font-medium text-[#27272A] group-hover:text-[#171717] pt-1">
                      填入提示词 →
                    </div>
                  </div>
                </button>
              </div>
            </div>
          </div>

          <!-- Projects Tab -->
          <div v-else-if="showcaseTab === 'projects'">
            <div v-if="loading" class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              <div v-for="i in 3" :key="i" class="h-[194px] rounded-2xl border border-[#ECECEF] bg-[#FAFAFA] animate-pulse"></div>
            </div>
            <div v-else>
              <p v-if="error" class="mb-3 text-[12px] text-[#71717A]">
                {{ error }}（当前为纯前端预览模式）
              </p>
              <ProjectGrid :projects="visibleProjects" />
            </div>
          </div>

          <!-- Templates Tab -->
          <div v-else class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            <button
              v-for="tpl in SHOWCASE_TEMPLATES"
              :key="tpl.id"
              type="button"
              class="group text-left rounded-2xl border border-[#ECECEF] bg-white hover:border-[#CFCFD8] hover:shadow-[0_6px_24px_rgba(0,0,0,0.04)] transition overflow-hidden flex flex-col"
              @click="useTemplate(tpl)"
            >
              <div
                class="h-[116px] w-full border-b border-[#F1F1F4] px-4 pt-3.5 pb-3 flex flex-col justify-between"
                :class="templateAccentBg(tpl.accent)"
              >
                <div class="flex items-center justify-between">
                  <span class="text-[11px] font-medium text-[#52525B]">{{ tpl.category }}</span>
                  <span class="text-[11px] text-[#8E8E93]">{{ tpl.mode === "team" ? "Team" : "Engineer" }}</span>
                </div>
                <div class="rounded-lg bg-white/95 border border-[#EBEBEF] p-2.5 shadow-[0_1px_2px_rgba(0,0,0,0.02)]">
                  <div class="h-2 w-1/2 rounded bg-[#E4E4E7]"></div>
                  <div class="mt-2 h-2 w-4/5 rounded bg-[#F1F1F4]"></div>
                  <div class="mt-1.5 h-2 w-3/5 rounded bg-[#F1F1F4]"></div>
                </div>
              </div>
              <div class="p-4 flex-1 flex flex-col justify-between gap-2">
                <div>
                  <div class="text-[14px] font-semibold text-[#171717] group-hover:text-[#2563EB] transition">
                    {{ tpl.title }}
                  </div>
                  <p class="mt-1 text-[12px] leading-relaxed text-[#71717A] line-clamp-2">
                    {{ tpl.description }}
                  </p>
                </div>
                <div class="text-[12px] font-medium text-[#27272A] group-hover:text-[#171717] pt-1">
                  填入提示词 →
                </div>
              </div>
            </button>
          </div>
        </div>
      </section>
    </main>

    <!-- Global API & Key Configuration Modal -->
    <ApiConfigModal :models="models" />
  </div>
</template>
