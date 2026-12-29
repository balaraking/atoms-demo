<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useRouter } from "vue-router";

import { ApiError, createProject } from "../api";
import { readByok } from "../byok";
import { projectPath } from "../projectPath";
import {
  SLIDES_HEADLINE,
  SLIDES_PLACEHOLDER,
  SLIDE_STYLES,
  buildSlidesFirstMessage,
  type SlideStyleId,
} from "../slides/home";
import {
  SLIDE_TEMPLATES,
  SLIDE_TEMPLATE_CATEGORIES,
  filterSlideTemplates,
  type SlideTemplateCategory,
  type SlideTemplateItem,
} from "../slides/templates";
import { useByokStore } from "../stores/byok";
import { usePendingStore } from "../stores/pending";
import { useProjectTitlesStore } from "../stores/projectTitles";
import { useWorkspaceStore } from "../stores/workspace";

const props = defineProps<{
  models: string[];
}>();

const emit = defineEmits<{
  created: [];
  exitSlides: [];
}>();

const router = useRouter();
const pending = usePendingStore();
const byok = useByokStore();
const projectTitles = useProjectTitlesStore();
const workspace = useWorkspaceStore();

const prompt = ref("");
const projectName = ref("");
const showNameRow = ref(false);
const selectedStyle = ref<SlideStyleId | null>(null);
const selectedTemplateId = ref<string | null>(null);
const activeCategory = ref<SlideTemplateCategory>("全部");
const model = ref("");
const styleMenuOpen = ref(false);
const submitting = ref(false);
const error = ref("");

const textareaEl = ref<HTMLTextAreaElement | null>(null);
const styleMenuEl = ref<HTMLElement | null>(null);
const heroEl = ref<HTMLElement | null>(null);

watch(
  () => props.models,
  (list) => {
    if (!model.value && list.length > 0) {
      model.value = list[0];
    }
  },
  { immediate: true },
);

const currentStyleLabel = computed(() => {
  if (!selectedStyle.value) return "智能";
  return SLIDE_STYLES.find((s) => s.id === selectedStyle.value)?.label ?? "智能";
});

const effectiveModelLabel = computed(() => {
  if (byok.configured && byok.config?.model) return byok.config.model;
  if (model.value) return model.value;
  return "默认模型";
});

const filteredTemplates = computed(() =>
  filterSlideTemplates(SLIDE_TEMPLATES, activeCategory.value),
);

/** 浅色背景平铺的倾斜幻灯片装饰卡片配置（纯视觉展示，不遮挡内容） */
const backdropSlides = [
  { id: "b1", bg: "bg-[#F4F3EF]", kicker: "MINIMAL", title: "Brand Strategy", accent: "bg-[#171717]", type: "editorial" },
  { id: "b2", bg: "bg-[#EEF3FA]", kicker: "Q4 REPORT", title: "Growth Metrics", accent: "bg-[#2563EB]", type: "chart" },
  { id: "b3", bg: "bg-[#F8F5EE]", kicker: "THESIS 2026", title: "Research Design", accent: "bg-[#52525B]", type: "split" },
  { id: "b4", bg: "bg-[#F1F5F2]", kicker: "PORTFOLIO", title: "Visual Archive", accent: "bg-[#15803D]", type: "gallery" },
  { id: "b5", bg: "bg-[#F6F1EE]", kicker: "LAUNCH", title: "Product Keynote", accent: "bg-[#B45309]", type: "hero" },
  { id: "b6", bg: "bg-[#FFFFFF]", kicker: "INSIGHTS", title: "Market Overview", accent: "bg-[#171717]", type: "chart" },
  { id: "b7", bg: "bg-[#F2F3F7]", kicker: "ROADMAP", title: "2026 Milestones", accent: "bg-[#3B82F6]", type: "split" },
  { id: "b8", bg: "bg-[#FAF6F0]", kicker: "EXHIBITION", title: "Curated Stories", accent: "bg-[#9A3412]", type: "editorial" },
  { id: "b9", bg: "bg-[#F3F5F4]", kicker: "WORKSHOP", title: "Design Systems", accent: "bg-[#0F766E]", type: "gallery" },
  { id: "b10", bg: "bg-[#F5F2F8]", kicker: "SUMMARY", title: "Key Takeaways", accent: "bg-[#4F46E5]", type: "hero" },
  { id: "b11", bg: "bg-[#F7F7F5]", kicker: "ANNUAL", title: "Executive Deck", accent: "bg-[#27272A]", type: "chart" },
  { id: "b12", bg: "bg-[#EFF5F8]", kicker: "ITINERARY", title: "Travel Guide", accent: "bg-[#0369A1]", type: "editorial" },
] as const;

function selectStyle(style: SlideStyleId | null) {
  selectedStyle.value = style;
  styleMenuOpen.value = false;
}

function applyTemplate(tpl: SlideTemplateItem) {
  selectedTemplateId.value = tpl.id;
  prompt.value = tpl.prompt;
  selectedStyle.value = tpl.style;
  error.value = "";
  heroEl.value?.scrollIntoView({ behavior: "smooth", block: "start" });
  textareaEl.value?.focus();
}

function onPromptKeydown(e: KeyboardEvent) {
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    submit();
  }
}

function onDocClick(ev: MouseEvent) {
  if (styleMenuOpen.value && styleMenuEl.value && !styleMenuEl.value.contains(ev.target as Node)) {
    styleMenuOpen.value = false;
  }
}

onMounted(() => {
  document.addEventListener("click", onDocClick);
  textareaEl.value?.focus();
});

onBeforeUnmount(() => {
  document.removeEventListener("click", onDocClick);
});

async function submit() {
  const message = prompt.value.trim();
  if (!message || submitting.value) return;
  submitting.value = true;
  error.value = "";
  try {
    const selectedModel = byok.configured && byok.config?.model ? byok.config.model : model.value || null;
    const customName = projectName.value.trim();
    const shouldAutoTitle = !customName;
    const project = await createProject({
      name: customName || undefined,
      auto_title: shouldAutoTitle,
      mode: "slides",
      model: selectedModel,
      workspace_id: workspace.activeId,
    });
    if (shouldAutoTitle) {
      void projectTitles.startAutoTitle(project.id, {
        message,
        mode: "slides",
        model: selectedModel,
        byok: readByok(),
      });
    }
    pending.set(project.id, buildSlidesFirstMessage(message, selectedStyle.value));
    emit("created");
    router.push(projectPath(project));
  } catch (e) {
    error.value = e instanceof ApiError
      ? `创建失败（${e.status}），请确认后端服务已启动`
      : "无法连接到服务端，请确认后端已运行";
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <div class="w-full shrink-0 flex flex-col bg-[#FAFAFA]">
    <!-- Hero Section with Subtle Light Tilted Slides Collage Backdrop -->
    <section
      ref="heroEl"
      class="relative shrink-0 w-full border-b border-[#EFEFF2] bg-[#FAFAFA] pt-14 sm:pt-20 pb-14 sm:pb-16 px-4 sm:px-8"
    >
      <!-- Tilted Light-Toned Slide Collage Background -->
      <div
        class="pointer-events-none select-none absolute inset-0 overflow-hidden"
        aria-hidden="true"
      >
        <div
          class="absolute -inset-x-16 -inset-y-12 grid grid-cols-3 sm:grid-cols-4 gap-5 -rotate-[7deg] scale-[1.08] opacity-[0.86]"
        >
          <div
            v-for="card in backdropSlides"
            :key="card.id"
            class="aspect-[16/10] rounded-2xl border border-[#DDDDE5] p-4 shadow-[0_6px_22px_rgba(15,23,42,0.05)] flex flex-col justify-between overflow-hidden"
            :class="card.bg"
          >
            <div class="flex items-center justify-between">
              <span class="text-[9px] font-semibold tracking-[0.12em] text-[#71717A]">
                {{ card.kicker }}
              </span>
              <span class="h-1.5 w-6 rounded-full opacity-35" :class="card.accent"></span>
            </div>

            <!-- Miniature slide visual layout -->
            <div v-if="card.type === 'chart'" class="flex items-end gap-1.5 h-10 pt-2">
              <div class="w-1/5 h-[42%] rounded-sm bg-[#D4D4DC]"></div>
              <div class="w-1/5 h-[68%] rounded-sm bg-[#C7D2FE]"></div>
              <div class="w-1/5 h-[55%] rounded-sm bg-[#D4D4DC]"></div>
              <div class="w-1/5 h-[90%] rounded-sm opacity-45" :class="card.accent"></div>
              <div class="w-1/5 h-[72%] rounded-sm bg-[#D4D4DC]"></div>
            </div>
            <div v-else-if="card.type === 'split'" class="grid grid-cols-5 gap-2 items-center my-1">
              <div class="col-span-3 space-y-1.5">
                <div class="text-[12px] font-semibold text-[#3F3F46] leading-tight truncate">
                  {{ card.title }}
                </div>
                <div class="h-1.5 w-4/5 rounded bg-[#D4D4DC]"></div>
                <div class="h-1.5 w-3/5 rounded bg-[#E4E4EA]"></div>
              </div>
              <div class="col-span-2 h-11 rounded-lg bg-white/80 border border-[#E4E4EA]"></div>
            </div>
            <div v-else-if="card.type === 'gallery'" class="grid grid-cols-3 gap-1.5 my-1">
              <div class="h-11 rounded-md bg-white/85 border border-[#E4E4EA]"></div>
              <div class="h-11 rounded-md bg-[#E8EAE6]"></div>
              <div class="h-11 rounded-md bg-white/85 border border-[#E4E4EA]"></div>
            </div>
            <div v-else class="space-y-1.5 my-1">
              <div class="text-[13px] font-semibold tracking-tight text-[#3F3F46] leading-snug truncate">
                {{ card.title }}
              </div>
              <div class="h-1.5 w-3/4 rounded bg-[#D4D4DC]"></div>
              <div class="h-1.5 w-1/2 rounded bg-[#E4E4EA]"></div>
            </div>

            <div class="flex items-center justify-between pt-1">
              <div class="h-1 w-10 rounded-full bg-[#D4D4DC]"></div>
              <div class="h-1 w-4 rounded-full bg-[#E4E4EA]"></div>
            </div>
          </div>
        </div>

        <!-- Soft Light Radial Scrim so center headline + composer stay crisp and bright -->
        <div
          class="absolute inset-0 bg-[radial-gradient(ellipse_54%_52%_at_50%_46%,rgba(250,250,250,0.94)_0%,rgba(250,250,250,0.74)_45%,rgba(250,250,250,0.14)_100%)]"
        />
        <div
          class="absolute inset-0 bg-gradient-to-b from-[#FAFAFA]/60 via-transparent to-[#FAFAFA]"
        />
      </div>

      <!-- Foreground Headline + Dedicated Slides Composer -->
      <div class="relative z-10 w-full max-w-[740px] mx-auto flex flex-col items-center">
        <h1
          class="text-[26px] sm:text-[36px] font-semibold tracking-[-0.025em] text-[#171717] text-center leading-[1.28] mb-7"
          style="text-wrap: balance"
        >
          {{ SLIDES_HEADLINE }}
        </h1>

        <form
          class="w-full rounded-[22px] bg-white/95 backdrop-blur-sm border border-[#E2E2E8] shadow-[0_8px_32px_rgba(15,23,42,0.06)] focus-within:border-[#CFCFD8] focus-within:shadow-[0_12px_38px_rgba(15,23,42,0.08)] transition"
          @submit.prevent="submit"
        >
          <div class="px-5 pt-4 pb-2">
            <textarea
              ref="textareaEl"
              v-model="prompt"
              rows="3"
              aria-label="输入幻灯片内容描述"
              :placeholder="SLIDES_PLACEHOLDER"
              class="w-full resize-none bg-transparent text-[15px] leading-[1.6] text-[#171717] placeholder:text-[#9CA3AF] focus:outline-none min-h-[92px]"
              @keydown="onPromptKeydown"
            />

            <!-- Optional Custom Project Name Row -->
            <div
              v-if="showNameRow"
              class="mt-1 mb-2 flex items-center gap-2 rounded-xl bg-[#FAFAFA] border border-[#EBEBEF] px-3 py-1.5"
            >
              <span class="text-[12px] text-[#71717A] shrink-0">项目名称</span>
              <input
                v-model="projectName"
                type="text"
                maxlength="40"
                placeholder="可选，留空自动取首句"
                aria-label="项目名称"
                class="flex-1 min-w-0 bg-transparent text-[13px] text-[#171717] placeholder:text-[#A1A1AA] focus:outline-none"
              />
              <button
                type="button"
                aria-label="收起项目名称输入"
                class="text-[12px] text-[#8E8E93] hover:text-[#171717]"
                @click="showNameRow = false"
              >
                收起
              </button>
            </div>
          </div>

          <!-- Composer Bottom Bar (mirrors reference: + | 幻灯片 | 智能 ∨ ... ↑) -->
          <div class="flex items-center justify-between gap-2 px-4 pb-3.5 pt-1">
            <!-- Left controls -->
            <div class="flex items-center gap-2 min-w-0">
              <button
                type="button"
                :aria-label="showNameRow ? '隐藏项目名称设置' : '添加项目名称'"
                :aria-expanded="showNameRow"
                title="自定义项目名称"
                class="h-8 w-8 rounded-full flex items-center justify-center text-[#52525B] hover:text-[#171717] hover:bg-[#F4F4F5] transition shrink-0"
                :class="showNameRow ? 'bg-[#F4F4F5] text-[#171717]' : ''"
                @click="showNameRow = !showNameRow"
              >
                <svg class="w-[18px] h-[18px]" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9">
                  <path stroke-linecap="round" stroke-linejoin="round" d="M12 5v14M5 12h14" />
                </svg>
              </button>

              <!-- Active Slides Mode Tag (clicking returns to Home) -->
              <button
                type="button"
                title="退出幻灯片模式并返回首页"
                class="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg bg-[#EEF2FF] border border-[#BFDBFE] text-[#2563EB] hover:bg-[#E0E7FF] text-[13px] font-medium transition whitespace-nowrap shrink-0"
                @click="emit('exitSlides')"
              >
                <svg class="w-4 h-4 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
                  <rect x="3" y="4" width="18" height="13" rx="2" />
                  <path stroke-linecap="round" d="M8 20h8M12 17v3" />
                </svg>
                <span>幻灯片</span>
                <svg class="w-3 h-3 opacity-70" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2">
                  <path stroke-linecap="round" stroke-linejoin="round" d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>

              <!-- Style Selector Dropdown (智能 ∨ / 极简 / 商务 / 节日 / 学术) -->
              <div ref="styleMenuEl" class="relative shrink-0">
                <button
                  type="button"
                  aria-haspopup="menu"
                  :aria-expanded="styleMenuOpen"
                  class="inline-flex items-center gap-1.5 h-8 px-2.5 rounded-lg text-[13px] font-medium text-[#3F3F46] hover:bg-[#F4F4F5] hover:text-[#171717] transition whitespace-nowrap"
                  @click.stop="styleMenuOpen = !styleMenuOpen"
                >
                  <svg class="w-3.5 h-3.5 text-[#71717A]" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
                    <path stroke-linecap="round" d="M4 7h10M18 7h2M4 17h4M12 17h8" />
                    <circle cx="16" cy="7" r="2" />
                    <circle cx="10" cy="17" r="2" />
                  </svg>
                  <span>{{ currentStyleLabel }}</span>
                  <svg class="w-3.5 h-3.5 text-[#71717A]" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <path stroke-linecap="round" stroke-linejoin="round" d="M6 9l6 6 6-6" />
                  </svg>
                </button>

                <div
                  v-if="styleMenuOpen"
                  role="menu"
                  class="absolute left-0 top-full mt-1.5 z-30 w-[176px] rounded-xl bg-white border border-[#E6E6EA] shadow-[0_12px_32px_rgba(0,0,0,0.09)] p-1"
                >
                  <button
                    type="button"
                    role="menuitem"
                    class="w-full text-left px-3 py-2 rounded-lg text-[13px] transition flex items-center justify-between"
                    :class="selectedStyle === null ? 'bg-[#F4F4F5] text-[#171717] font-medium' : 'text-[#3F3F46] hover:bg-[#FAFAFA]'"
                    @click="selectStyle(null)"
                  >
                    <span>智能（自动匹配）</span>
                    <span v-if="selectedStyle === null" class="text-[11px] text-[#2563EB]">✓</span>
                  </button>
                  <button
                    v-for="st in SLIDE_STYLES"
                    :key="st.id"
                    type="button"
                    role="menuitem"
                    class="w-full text-left px-3 py-2 rounded-lg text-[13px] transition flex items-center justify-between mt-0.5"
                    :class="selectedStyle === st.id ? 'bg-[#F4F4F5] text-[#171717] font-medium' : 'text-[#3F3F46] hover:bg-[#FAFAFA]'"
                    @click="selectStyle(st.id)"
                  >
                    <span>{{ st.label }}风格</span>
                    <span v-if="selectedStyle === st.id" class="text-[11px] text-[#2563EB]">✓</span>
                  </button>
                </div>
              </div>
            </div>

            <!-- Right controls -->
            <div class="flex items-center gap-2 shrink-0">
              <select
                v-if="models.length > 0 && !(byok.configured && byok.config?.model)"
                v-model="model"
                aria-label="选择模型"
                class="hidden sm:block h-8 max-w-[140px] truncate rounded-lg bg-transparent px-2 text-[13px] text-[#52525B] hover:bg-[#F4F4F5] hover:text-[#171717] focus:outline-none transition cursor-pointer"
              >
                <option v-for="m in models" :key="m" :value="m">{{ m }}</option>
              </select>
              <button
                v-else-if="byok.configured && byok.config?.model"
                type="button"
                class="hidden sm:inline-flex items-center h-8 max-w-[160px] rounded-lg px-2 text-[12px] text-[#71717A] hover:bg-[#F4F4F5] hover:text-[#171717] transition"
                :title="`当前模型：${effectiveModelLabel}（点击修改）`"
                @click="byok.openModal()"
              >
                <span class="truncate">{{ effectiveModelLabel }}</span>
              </button>

              <button
                type="submit"
                aria-label="生成幻灯片"
                :disabled="!prompt.trim() || submitting"
                class="h-9 w-9 rounded-full flex items-center justify-center transition shrink-0"
                :class="
                  prompt.trim() && !submitting
                    ? 'bg-[#171717] text-white hover:bg-[#27272A] cursor-pointer shadow-sm'
                    : 'bg-[#C4C4C8] text-white cursor-not-allowed'
                "
              >
                <svg v-if="!submitting" class="w-[18px] h-[18px]" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2">
                  <path stroke-linecap="round" stroke-linejoin="round" d="M12 19V5M5 12l7-7 7 7" />
                </svg>
                <svg v-else class="w-4 h-4 animate-spin" viewBox="0 0 24 24" fill="none">
                  <circle class="opacity-30" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="3" />
                  <path class="opacity-90" fill="currentColor" d="M4 12a8 8 0 018-8v3a5 5 0 00-5 5H4z" />
                </svg>
              </button>
            </div>
          </div>
        </form>

        <div
          v-if="error"
          role="alert"
          class="mt-3 w-full max-w-[710px] rounded-xl bg-[#FEF2F2] border border-[#FECACA] px-4 py-2.5 text-[13px] text-[#B91C1C]"
        >
          {{ error }}
        </div>
      </div>
    </section>

    <!-- Slide Templates Gallery Section (选择模板) -->
    <section class="w-full shrink-0 max-w-[1160px] mx-auto px-5 sm:px-9 pt-8 pb-16">
      <div class="flex items-baseline justify-between gap-4">
        <h2 class="text-[18px] font-semibold tracking-[-0.015em] text-[#171717]">
          选择模板
        </h2>
        <span class="text-[12px] text-[#71717A]">点击任意模板即可一键填入演示大纲</span>
      </div>

      <!-- Category Filter Tabs -->
      <div
        class="mt-4 mb-6 flex items-center gap-1.5 overflow-x-auto pb-1"
        role="tablist"
        aria-label="幻灯片模板分类"
      >
        <button
          v-for="cat in SLIDE_TEMPLATE_CATEGORIES"
          :key="cat"
          type="button"
          role="tab"
          :aria-selected="activeCategory === cat"
          class="px-3.5 py-1.5 rounded-full text-[13px] transition whitespace-nowrap shrink-0"
          :class="
            activeCategory === cat
              ? 'bg-[#E9E9EC] text-[#171717] font-medium'
              : 'text-[#71717A] hover:text-[#171717] hover:bg-[#EFEFF2]'
          "
          @click="activeCategory = cat"
        >
          {{ cat }}
        </button>
      </div>

      <!-- 4-Column Slide Templates Grid -->
      <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <button
          v-for="tpl in filteredTemplates"
          :key="tpl.id"
          type="button"
          class="group text-left rounded-[16px] bg-white border transition overflow-hidden flex flex-col"
          :class="
            selectedTemplateId === tpl.id
              ? 'border-[#2563EB] ring-2 ring-[#2563EB]/15 shadow-[0_8px_24px_rgba(37,99,235,0.08)]'
              : 'border-[#E6E6EA] hover:border-[#CFCFD8] hover:shadow-[0_8px_24px_rgba(0,0,0,0.05)]'
          "
          @click="applyTemplate(tpl)"
        >
          <!-- Bespoke 16:10 Slide Cover Artwork -->
          <div class="aspect-[16/10] w-full border-b border-[#F1F1F4] overflow-hidden relative">
            <!-- 1. Swiss Minimal -->
            <div
              v-if="tpl.variant === 'swiss-minimal'"
              class="h-full w-full bg-[#F8F8F7] p-4 flex flex-col justify-between"
            >
              <div class="flex items-center justify-between text-[9px] text-[#71717A] tracking-[0.14em]">
                <span>01 / DECK</span>
                <span>2026</span>
              </div>
              <div>
                <div class="text-[17px] font-bold tracking-[-0.03em] text-[#171717] leading-tight">
                  Minimal<br />Presentation
                </div>
                <div class="mt-2 h-[2px] w-9 bg-[#171717]"></div>
              </div>
              <div class="flex items-center justify-between">
                <span class="text-[10px] text-[#71717A]">Clean Editorial Layout</span>
                <span class="w-4 h-4 rounded-full border border-[#D4D4D8]"></span>
              </div>
            </div>

            <!-- 2. Business Growth -->
            <div
              v-else-if="tpl.variant === 'business-growth'"
              class="h-full w-full bg-[#F2F6FC] p-4 flex flex-col justify-between"
            >
              <div class="flex items-center justify-between">
                <span class="text-[10px] font-semibold text-[#1D4ED8]">ANNUAL REVIEW</span>
                <span class="text-[10px] font-mono tabular-nums text-[#3B82F6]">+34.8%</span>
              </div>
              <div class="grid grid-cols-5 gap-1.5 items-end h-14 px-1">
                <div class="h-[38%] rounded-t bg-[#BFDBFE]"></div>
                <div class="h-[56%] rounded-t bg-[#93C5FD]"></div>
                <div class="h-[48%] rounded-t bg-[#BFDBFE]"></div>
                <div class="h-[78%] rounded-t bg-[#60A5FA]"></div>
                <div class="h-[100%] rounded-t bg-[#2563EB]"></div>
              </div>
              <div class="flex items-center justify-between text-[10px] text-[#475569]">
                <span>年度业务复盘</span>
                <span class="font-mono tabular-nums">Q1 — Q4</span>
              </div>
            </div>

            <!-- 3. Product Launch -->
            <div
              v-else-if="tpl.variant === 'product-launch'"
              class="h-full w-full bg-[#FDFBF7] p-4 flex flex-col justify-between"
            >
              <div class="flex items-center justify-between">
                <span class="text-[10px] font-semibold text-[#171717]">NEW RELEASE</span>
                <span class="h-2 w-2 rounded-full bg-[#EA580C]"></span>
              </div>
              <div class="grid grid-cols-12 gap-2.5 items-center">
                <div class="col-span-7 space-y-1.5">
                  <div class="text-[14px] font-bold tracking-tight text-[#171717] leading-snug">
                    新品发布<br />全案策略
                  </div>
                  <div class="h-1.5 w-4/5 rounded bg-[#E7E5E4]"></div>
                </div>
                <div class="col-span-5 aspect-square rounded-xl bg-gradient-to-br from-[#FFEDD5] to-[#FED7AA] border border-[#FDBA74]/40 flex items-center justify-center">
                  <div class="w-6 h-6 rounded-lg bg-white/90 shadow-xs"></div>
                </div>
              </div>
              <div class="text-[10px] text-[#78716C]">Go-To-Market Playbook</div>
            </div>

            <!-- 4. Gray Photo Portfolio -->
            <div
              v-else-if="tpl.variant === 'photo-portfolio'"
              class="h-full w-full bg-[#EFEFEF] p-4 flex flex-col justify-between"
            >
              <div class="text-[9px] tracking-[0.16em] text-[#71717A]">PORTFOLIO ARCHIVE</div>
              <div class="grid grid-cols-3 gap-2 my-1">
                <div class="aspect-[4/5] rounded-md bg-[#D4D4D8]"></div>
                <div class="aspect-[4/5] rounded-md bg-[#18181B] flex items-end p-1.5">
                  <div class="h-1 w-4 rounded bg-white/80"></div>
                </div>
                <div class="aspect-[4/5] rounded-md bg-[#E4E4E7] border border-[#D4D4D8]"></div>
              </div>
              <div class="flex items-center justify-between text-[10px] text-[#52525B]">
                <span>Selected Works</span>
                <span>01 — 08</span>
              </div>
            </div>

            <!-- 5. Academic Thesis -->
            <div
              v-else-if="tpl.variant === 'academic-thesis'"
              class="h-full w-full bg-[#F7F8FA] p-4 flex flex-col justify-between"
            >
              <div class="flex items-center justify-between text-[9px] text-[#64748B]">
                <span>THESIS DEFENSE</span>
                <span>METHODOLOGY</span>
              </div>
              <div class="rounded-lg bg-white border border-[#E2E8F0] p-2.5 space-y-2">
                <div class="text-[12px] font-semibold text-[#0F172A]">研究框架与实验验证</div>
                <div class="flex items-center gap-1.5">
                  <span class="flex-1 h-4 rounded bg-[#F1F5F9] border border-[#E2E8F0]"></span>
                  <span class="text-[9px] text-[#94A3B8]">→</span>
                  <span class="flex-1 h-4 rounded bg-[#EFF6FF] border border-[#BFDBFE]"></span>
                  <span class="text-[9px] text-[#94A3B8]">→</span>
                  <span class="flex-1 h-4 rounded bg-[#F1F5F9] border border-[#E2E8F0]"></span>
                </div>
              </div>
              <div class="h-1 w-16 rounded-full bg-[#CBD5E1]"></div>
            </div>

            <!-- 6. Data Infographic -->
            <div
              v-else-if="tpl.variant === 'data-infographic'"
              class="h-full w-full bg-[#F3FAF7] p-4 flex flex-col justify-between"
            >
              <div class="flex items-center justify-between">
                <span class="text-[10px] font-semibold text-[#0F766E]">DATA INSIGHTS</span>
                <span class="text-[10px] font-mono tabular-nums text-[#0F766E]">2026</span>
              </div>
              <div class="space-y-2">
                <div class="space-y-1">
                  <div class="flex justify-between text-[9px] text-[#475569] tabular-nums">
                    <span>AI 协同工具</span><span>68%</span>
                  </div>
                  <div class="h-2 w-full rounded-full bg-[#D1FAE5] overflow-hidden">
                    <div class="h-full w-[68%] rounded-full bg-[#0D9488]"></div>
                  </div>
                </div>
                <div class="space-y-1">
                  <div class="flex justify-between text-[9px] text-[#475569] tabular-nums">
                    <span>自动化工作流</span><span>45%</span>
                  </div>
                  <div class="h-2 w-full rounded-full bg-[#D1FAE5] overflow-hidden">
                    <div class="h-full w-[45%] rounded-full bg-[#14B8A6]"></div>
                  </div>
                </div>
              </div>
              <div class="text-[10px] text-[#64748B]">Industry Benchmark</div>
            </div>

            <!-- 7. Creative Event -->
            <div
              v-else-if="tpl.variant === 'creative-event'"
              class="h-full w-full bg-[#FDF5F3] p-4 flex flex-col justify-between"
            >
              <div class="flex items-center justify-between text-[9px] text-[#9A3412] tracking-[0.12em]">
                <span>CREATIVE SUMMIT</span>
                <span>WINTER</span>
              </div>
              <div class="flex items-center justify-between gap-2">
                <div class="text-[15px] font-bold text-[#7C2D12] leading-snug">
                  创意活动<br />体验策划
                </div>
                <div class="w-11 h-11 rounded-full bg-[#FDBA74]/50 border border-[#FB923C]/40 shrink-0"></div>
              </div>
              <div class="flex gap-1.5">
                <span class="h-1.5 w-8 rounded-full bg-[#EA580C]/60"></span>
                <span class="h-1.5 w-4 rounded-full bg-[#FDBA74]"></span>
              </div>
            </div>

            <!-- 8. Travel Itinerary -->
            <div
              v-else
              class="h-full w-full bg-[#F4F7FA] p-4 flex flex-col justify-between"
            >
              <div class="flex items-center justify-between text-[9px] text-[#475569] tracking-[0.1em]">
                <span>7-DAY ROUTE</span>
                <span>TRAVEL DECK</span>
              </div>
              <div class="space-y-1.5">
                <div class="text-[14px] font-bold text-[#0F172A]">深度行程路线演示</div>
                <div class="flex items-center gap-1 pt-0.5">
                  <span class="h-2 w-2 rounded-full bg-[#0284C7]"></span>
                  <span class="flex-1 h-[1.5px] bg-[#BAE6FD]"></span>
                  <span class="h-2 w-2 rounded-full bg-[#0284C7]"></span>
                  <span class="flex-1 h-[1.5px] bg-[#BAE6FD]"></span>
                  <span class="h-2 w-2 rounded-full bg-[#0284C7]"></span>
                </div>
              </div>
              <div class="flex items-center justify-between text-[10px] text-[#64748B]">
                <span>Day 01 — Day 07</span>
                <span>路线 · 贴士</span>
              </div>
            </div>
          </div>

          <!-- Template Title & Clean Metadata -->
          <div class="px-3.5 py-3 flex-1 flex flex-col justify-between gap-1">
            <div class="text-[13px] font-semibold text-[#171717] group-hover:text-[#2563EB] transition truncate">
              {{ tpl.title }}
            </div>
            <div class="text-[12px] text-[#71717A] line-clamp-1">
              {{ tpl.category }} · {{ tpl.pagesLabel }}
            </div>
          </div>
        </button>
      </div>
    </section>
  </div>
</template>
