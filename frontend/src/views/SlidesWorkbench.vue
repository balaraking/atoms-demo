<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useRouter } from "vue-router";

import { readProjectFile } from "../api";
import { readByok } from "../byok";
import ApiConfigModal from "../components/ApiConfigModal.vue";
import ChatPanel from "../components/ChatPanel.vue";
import SlideFrame from "../components/slides/SlideFrame.vue";
import { usePreviewReload } from "../composables/usePreviewReload";
import { useProjectRun } from "../composables/useProjectRun";
import {
  hasIndexHtml,
  probePreviewReady,
  resolvePreviewPlaceholder,
  shouldShowPreviewFrame,
} from "../previewState";
import { exportProjectSlidesToPptx, type PptxExportMode } from "../slides/exportPptx";
import { wantedPage, type SlidesState } from "../slides/messages";
import { parseSpeechMarkdown } from "../slides/pptxLayout";
import { useAguiStore } from "../stores/agui";
import { useByokStore } from "../stores/byok";
import type { ChatUpdatePayload } from "../types";

/**
 * 幻灯片工作台 /s/:pid：左侧对话 + 中间缩略图栏（IntersectionObserver 懒加载）+ 右侧当前页。
 * 支持全屏演讲模式、按页保存的演讲者备注（随 PPTX 导出）以及单页定向优化。
 */
const props = defineProps<{ pid: string }>();

const THUMB_WIDTH = 120;
const EAGER_THUMB_COUNT = 6;
const NEAR_THUMB_REACH = 3;
const FALLBACK_WIDTH = 960;
const STAGE_PADDING = 32;

const router = useRouter();
const agui = useAguiStore();
const byok = useByokStore();
const hasByok = computed(() => byok.configured);

const { detail, loading, userEntries, mode, model, models, loadError, sendChat, stop } = useProjectRun(
  () => props.pid,
  { fixedMode: "slides" },
);
const isProjectLoading = computed(() => loading.value && !detail.value && !loadError.value);
const { reloadTick } = usePreviewReload();

const slideState = ref<SlidesState>({ current: 0, total: 0, titles: [] });
const current = ref(1);
const userNavigated = ref(false);
const probeOk = ref(false);
const probing = ref(false);
const exportingPptx = ref(false);
const exportMode = ref<PptxExportMode>("hybrid");
const exportMenuOpen = ref(false);
const exportMenuRef = ref<HTMLElement | null>(null);
const exportError = ref("");
let exportErrorTimer: ReturnType<typeof setTimeout> | null = null;
let probeController: AbortController | null = null;
const mainFrame = ref<InstanceType<typeof SlideFrame> | null>(null);
const presentFrame = ref<InstanceType<typeof SlideFrame> | null>(null);
const stageBodyEl = ref<HTMLElement | null>(null);
const railEl = ref<HTMLElement | null>(null);
const mainWidth = ref(0);
const presentWidth = ref(FALLBACK_WIDTH);
let resizeObserver: ResizeObserver | null = null;

// P1: IntersectionObserver lazy-loading for thumbnail iframes on 20+ slide decks
const visibleThumbs = ref<Set<number>>(new Set());
let thumbObserver: IntersectionObserver | null = null;

// P2: Presenter fullscreen overlay & speaker notes (persisted per project in localStorage)
const presenting = ref(false);
const notesOpen = ref(false);
const notesByPage = ref<Record<number, string>>({});

function notesStorageKey(pid: string): string {
  return `atoms:slides-notes:${pid}`;
}

function loadSpeakerNotes(pid: string) {
  try {
    const raw = localStorage.getItem(notesStorageKey(pid));
    if (!raw) {
      notesByPage.value = {};
      return;
    }
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object") {
      const clean: Record<number, string> = {};
      for (const [k, v] of Object.entries(parsed)) {
        const n = Number(k);
        if (Number.isInteger(n) && n > 0 && typeof v === "string") {
          clean[n] = v;
        }
      }
      notesByPage.value = clean;
    } else {
      notesByPage.value = {};
    }
  } catch {
    notesByPage.value = {};
  }
}

function saveSpeakerNotes() {
  try {
    localStorage.setItem(notesStorageKey(props.pid), JSON.stringify(notesByPage.value));
  } catch {
    /* localStorage quota / private mode */
  }
}

const currentNote = computed({
  get: () => notesByPage.value[current.value] ?? "",
  set: (val: string) => {
    const next = { ...notesByPage.value };
    if (val) next[current.value] = val;
    else delete next[current.value];
    notesByPage.value = next;
    saveSpeakerNotes();
  },
});

const hasSlides = computed(() => slideState.value.total > 0);
const hasIndex = computed(() => hasIndexHtml(detail.value?.files));
const hasSpeechMd = computed(() =>
  (detail.value?.files ?? []).some((p) => p.replace(/^\.?\//, "").toLowerCase() === "speech.md"),
);
const indexExists = computed(() =>
  shouldShowPreviewFrame({ hasIndex: hasIndex.value, probeOk: probeOk.value }),
);
const currentTitle = computed(() => slideState.value.titles[current.value - 1] ?? "");
const placeholder = computed(() =>
  resolvePreviewPlaceholder({
    loading: !detail.value && !loadError.value,
    runActive: agui.runActive,
    kind: "slides",
  }),
);
const pageCountText = computed(() => {
  if (hasSlides.value) return `${slideState.value.current} / ${slideState.value.total}`;
  return agui.runActive ? "" : "1 / 1";
});

async function onExportPptx(modeOverride?: PptxExportMode) {
  if (!indexExists.value || agui.runActive || exportingPptx.value) return;
  const targetMode = modeOverride ?? exportMode.value;
  exportMode.value = targetMode;
  exportMenuOpen.value = false;
  exportingPptx.value = true;
  exportError.value = "";
  if (exportErrorTimer) {
    clearTimeout(exportErrorTimer);
    exportErrorTimer = null;
  }
  try {
    await exportProjectSlidesToPptx(
      props.pid,
      detail.value?.project.name,
      detail.value?.files ?? [],
      notesByPage.value,
      targetMode,
    );
  } catch (err) {
    exportError.value = err instanceof Error ? err.message : "导出失败";
    exportErrorTimer = setTimeout(() => {
      exportError.value = "";
      exportErrorTimer = null;
    }, 5000);
  } finally {
    exportingPptx.value = false;
  }
}

function onDocClick(e: MouseEvent) {
  if (!exportMenuOpen.value) return;
  const root = exportMenuRef.value;
  if (root && e.target instanceof Node && !root.contains(e.target)) {
    exportMenuOpen.value = false;
  }
}

async function onOptimizeCurrentSlide() {
  if (!hasSlides.value || agui.runActive) return;
  const label = currentTitle.value ? `第 ${current.value} 页（${currentTitle.value}）` : `第 ${current.value} 页`;
  await sendChat({
    message: `请仅优化${label}的视觉排版、信息层级与留白对比，保持其他页面内容和整体主题风格不变。`,
    mode: "slides",
    model: model.value || null,
    byok: readByok(),
  });
}

function openPresenter() {
  if (!indexExists.value || !hasSlides.value) return;
  measurePresenter();
  presenting.value = true;
}

function closePresenter() {
  presenting.value = false;
}

function measurePresenter() {
  const w = window.innerWidth - 64;
  const h = window.innerHeight - 132;
  if (w > 0 && h > 0) {
    presentWidth.value = Math.floor(Math.min(w, (h * 16) / 9));
  }
}

function abortProbe() {
  if (probeController) {
    probeController.abort();
    probeController = null;
  }
}

async function verifyPreview() {
  abortProbe();
  if (!hasIndex.value) {
    probing.value = false;
    probeOk.value = false;
    return;
  }
  const controller = new AbortController();
  probeController = controller;
  probing.value = true;
  const ok = await probePreviewReady(props.pid, controller.signal);
  if (controller.signal.aborted || probeController !== controller) return;
  probeController = null;
  probing.value = false;
  probeOk.value = ok;
}

watch(
  () => props.pid,
  (nextPid) => {
    slideState.value = { current: 0, total: 0, titles: [] };
    current.value = 1;
    userNavigated.value = false;
    presenting.value = false;
    probing.value = false;
    visibleThumbs.value = new Set();
    loadSpeakerNotes(nextPid);
    if (hasIndex.value) void verifyPreview();
  },
  { immediate: true },
);

watch(
  [hasIndex, reloadTick],
  ([indexPresent]) => {
    if (!indexPresent) {
      abortProbe();
      probing.value = false;
      probeOk.value = false;
      return;
    }
    void verifyPreview();
  },
  { immediate: true },
);

async function syncSpeechNotesFromWorkspace(pid: string) {
  if (!hasSpeechMd.value) return;
  try {
    const res = await readProjectFile(pid, "speech.md");
    if (pid !== props.pid) return;
    const parsed = parseSpeechMarkdown(res.content);
    const entries = Object.entries(parsed);
    if (entries.length === 0) return;
    const merged = { ...notesByPage.value };
    let changed = false;
    for (const [k, text] of entries) {
      const page = Number(k);
      if (Number.isInteger(page) && page > 0 && !merged[page]?.trim() && text.trim()) {
        merged[page] = text;
        changed = true;
      }
    }
    if (changed) notesByPage.value = merged;
  } catch {
    /* Optional speech.md unreadable: keep local notes */
  }
}

watch(
  [() => props.pid, hasSpeechMd, reloadTick],
  ([pid, present]) => {
    if (present) void syncSpeechNotesFromWorkspace(pid);
  },
  { immediate: true },
);

function onFrameState(state: SlidesState) {
  slideState.value = state;
  const wanted = wantedPage(userNavigated.value, current.value, state.total);
  if (state.current !== wanted) {
    mainFrame.value?.goTo(wanted);
    if (presenting.value) presentFrame.value?.goTo(wanted);
  } else {
    current.value = state.current;
  }
}

function onPresentFrameState(state: SlidesState) {
  if (state.current !== current.value) {
    presentFrame.value?.goTo(current.value);
  }
}

function go(page: number) {
  if (!hasSlides.value) return;
  userNavigated.value = true;
  current.value = wantedPage(true, page, slideState.value.total);
  mainFrame.value?.goTo(current.value);
  if (presenting.value) presentFrame.value?.goTo(current.value);
}

function onKey(e: KeyboardEvent) {
  const target = e.target as HTMLElement | null;
  if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) {
    return;
  }
  if (e.key === "Escape") {
    if (exportMenuOpen.value) {
      exportMenuOpen.value = false;
      return;
    }
    if (presenting.value) {
      e.preventDefault();
      closePresenter();
      return;
    }
  }
  if (e.key === "ArrowRight" || e.key === "PageDown" || (presenting.value && e.key === " ")) {
    e.preventDefault();
    go(current.value + 1);
  } else if (e.key === "ArrowLeft" || e.key === "PageUp") {
    e.preventDefault();
    go(current.value - 1);
  }
}

function measure() {
  const el = stageBodyEl.value;
  if (!el) return;
  const width = el.clientWidth - STAGE_PADDING;
  const height = el.clientHeight - STAGE_PADDING;
  if (width <= 0 || height <= 0) return;
  mainWidth.value = Math.floor(Math.min(width, (height * 16) / 9));
}

function setupThumbObserver() {
  thumbObserver?.disconnect();
  thumbObserver = null;
  const rail = railEl.value;
  if (!rail || typeof IntersectionObserver === "undefined") return;
  thumbObserver = new IntersectionObserver(
    (entries) => {
      let changed = false;
      const next = new Set(visibleThumbs.value);
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const raw = (entry.target as HTMLElement).dataset.slide;
        const page = Number(raw);
        if (Number.isInteger(page) && page > 0 && !next.has(page)) {
          next.add(page);
          changed = true;
        }
      }
      if (changed) visibleThumbs.value = next;
    },
    { root: rail, rootMargin: "160px 0px" },
  );
  for (const node of rail.querySelectorAll("[data-slide]")) {
    thumbObserver.observe(node);
  }
}

watch(
  [railEl, () => slideState.value.total],
  async () => {
    await nextTick();
    setupThumbObserver();
  },
);

watch(stageBodyEl, (el, _, onCleanup) => {
  measure();
  if (!el || typeof ResizeObserver === "undefined") return;
  resizeObserver = new ResizeObserver(measure);
  resizeObserver.observe(el);
  onCleanup(() => {
    resizeObserver?.disconnect();
    resizeObserver = null;
  });
});

watch(current, async (page) => {
  await nextTick();
  railEl.value?.querySelector(`[data-slide="${page}"]`)?.scrollIntoView({ block: "nearest" });
});

function thumbLoaded(page: number): boolean {
  if (typeof IntersectionObserver === "undefined") return true;
  if (page <= EAGER_THUMB_COUNT) return true;
  if (Math.abs(page - current.value) <= NEAR_THUMB_REACH) return true;
  return visibleThumbs.value.has(page);
}

onMounted(() => {
  window.addEventListener("keydown", onKey);
  window.addEventListener("resize", measurePresenter);
  document.addEventListener("click", onDocClick);
  if (!mainWidth.value) mainWidth.value = FALLBACK_WIDTH;
  measurePresenter();
});
onBeforeUnmount(() => {
  abortProbe();
  if (exportErrorTimer) clearTimeout(exportErrorTimer);
  window.removeEventListener("keydown", onKey);
  window.removeEventListener("resize", measurePresenter);
  document.removeEventListener("click", onDocClick);
  resizeObserver?.disconnect();
  thumbObserver?.disconnect();
});
</script>

<template>
  <div class="h-screen w-full flex flex-col bg-[#F7F7F8] text-[#171717] overflow-hidden">
    <!-- Top Bar -->
    <header class="h-12 px-3 flex items-center gap-3 shrink-0">
      <div class="flex items-center gap-2 w-full md:w-[30%] md:min-w-[330px] md:max-w-[400px] shrink-0">
        <button
          type="button"
          aria-label="返回首页"
          title="返回首页"
          class="w-7 h-7 rounded-full bg-[#171717] flex items-center justify-center shrink-0 hover:opacity-90 transition"
          @click="router.push('/')"
        >
          <svg class="w-4 h-4 text-white" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
            <circle cx="9.2" cy="9.2" r="3.4" />
            <circle cx="15.4" cy="14.8" r="2.5" />
            <circle cx="15.8" cy="8.4" r="1.6" />
          </svg>
        </button>
        <span v-if="isProjectLoading" class="inline-flex items-center gap-2 min-w-0">
          <span
            class="w-3.5 h-3.5 rounded-full border-[1.75px] border-[#D4D4D8] border-t-[#171717] animate-spin shrink-0"
            aria-hidden="true"
          ></span>
          <span class="h-3.5 w-24 rounded-md atoms-shimmer" aria-hidden="true"></span>
          <span class="sr-only">加载中…</span>
        </span>
        <h1 v-else class="text-[14px] font-semibold truncate">
          {{ detail?.project.name || (loadError ? `项目 ${pid}` : "加载中…") }}
        </h1>
      </div>

      <div class="flex-1 min-w-0 flex items-center justify-end gap-2">
        <span
          v-if="agui.runActive"
          class="inline-flex items-center gap-1.5 h-8 px-3 rounded-full bg-[#EFF4FF] border border-[#BFDBFE] text-[12px] font-medium text-[#2563EB] whitespace-nowrap"
        >
          <span>正在制作幻灯片</span>
          <span class="w-1.5 h-1.5 rounded-full bg-[#2563EB] animate-pulse"></span>
        </span>
        <span v-else-if="loadError" class="text-[12px] text-[#8E8E93]">{{ loadError }}</span>
        <span v-if="exportError" class="text-[12px] text-[#DC2626] truncate max-w-[200px]" :title="exportError">
          导出失败：{{ exportError }}
        </span>

        <button
          type="button"
          :disabled="!indexExists || !hasSlides"
          class="hidden sm:inline-flex items-center gap-1.5 h-8 px-3 rounded-xl text-[12px] font-medium border border-[#E6E6EA] bg-white hover:border-[#171717] text-[#27272A] disabled:opacity-40 disabled:cursor-not-allowed transition whitespace-nowrap"
          @click="openPresenter"
        >
          <svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9">
            <polygon points="6 4 20 12 6 20 6 4" stroke-linejoin="round" />
          </svg>
          <span>演讲模式</span>
        </button>

        <button
          type="button"
          class="h-8 px-3 rounded-full text-[12px] font-medium border transition whitespace-nowrap"
          :class="
            hasByok || byok.envConfigured
              ? 'bg-[#ECFDF5] border-[#BBF7D0] text-[#15803D] hover:bg-[#DCFCE7]'
              : 'bg-white border-[#3B82F6]/45 text-[#2563EB] hover:bg-[#EFF6FF]'
          "
          @click="byok.openModal()"
        >
          {{
            hasByok
              ? `API · ${byok.hostLabel}`
              : byok.envConfigured
                ? `API · ${byok.effectiveHostLabel}`
                : "配置 API Key"
          }}
        </button>

        <div ref="exportMenuRef" class="relative inline-flex items-stretch">
          <button
            type="button"
            :disabled="!indexExists || agui.runActive || exportingPptx"
            :title="exportMode === 'hybrid' ? '高保真可编辑：除文字外 100% 高清还原，文字可改' : '纯画面原样导出：整页 100% 原封不动'"
            class="h-8 pl-3.5 pr-2.5 rounded-l-xl text-[12px] font-medium bg-[#6393F8] hover:bg-[#4F83F5] disabled:opacity-45 disabled:cursor-not-allowed text-white inline-flex items-center justify-center gap-1.5 transition whitespace-nowrap cursor-pointer"
            @click="onExportPptx()"
          >
            <svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <path stroke-linecap="round" stroke-linejoin="round" d="M12 4v11m0 0l-4-4m4 4l4-4M4 17v2a1 1 0 001 1h14a1 1 0 001-1v-2" />
            </svg>
            <span>{{ exportingPptx ? "导出中…" : "导出 PPTX" }}</span>
          </button>
          <button
            type="button"
            :disabled="!indexExists || agui.runActive || exportingPptx"
            aria-label="选择 PPTX 导出模式"
            :aria-expanded="exportMenuOpen ? 'true' : 'false'"
            class="h-8 px-2 rounded-r-xl border-l border-white/25 bg-[#6393F8] hover:bg-[#4F83F5] disabled:opacity-45 disabled:cursor-not-allowed text-white inline-flex items-center justify-center transition cursor-pointer"
            @click="exportMenuOpen = !exportMenuOpen"
          >
            <svg class="w-3.5 h-3.5 transition-transform" :class="exportMenuOpen ? 'rotate-180' : ''" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
              <path fill-rule="evenodd" d="M5.23 7.21a.75.75 0 011.06.02L10 11.168l3.71-3.938a.75.75 0 111.08 1.04l-4.25 4.5a.75.75 0 01-1.08 0l-4.25-4.5a.75.75 0 01.02-1.06z" clip-rule="evenodd" />
            </svg>
          </button>

          <div
            v-if="exportMenuOpen"
            role="menu"
            aria-label="PPTX 导出模式"
            class="absolute right-0 top-[calc(100%+6px)] z-50 w-[264px] rounded-xl bg-white border border-[#E6E6EA] shadow-lg py-1.5 text-left"
          >
            <button
              type="button"
              role="menuitemradio"
              :aria-checked="exportMode === 'hybrid' ? 'true' : 'false'"
              class="w-full px-3 py-2 text-left hover:bg-[#F5F7FF] transition flex items-start gap-2.5 cursor-pointer"
              @click="onExportPptx('hybrid')"
            >
              <span
                class="mt-0.5 w-4 h-4 rounded-full border flex items-center justify-center shrink-0"
                :class="exportMode === 'hybrid' ? 'border-[#2563EB] bg-[#2563EB] text-white' : 'border-[#D4D4D8]'"
              >
                <svg v-if="exportMode === 'hybrid'" class="w-2.5 h-2.5" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="2">
                  <path d="M2.5 6.2L4.8 8.5L9.5 3.5" stroke-linecap="round" stroke-linejoin="round" />
                </svg>
              </span>
              <span class="min-w-0">
                <span class="block text-[12px] font-semibold text-[#171717]">高保真可编辑（推荐）</span>
                <span class="block text-[11px] text-[#71717A] leading-snug mt-0.5">
                  除文字外 100% 高清还原底图，标题和正文可在 PPT/WPS 中直接修改
                </span>
              </span>
            </button>
            <button
              type="button"
              role="menuitemradio"
              :aria-checked="exportMode === 'image' ? 'true' : 'false'"
              class="w-full px-3 py-2 text-left hover:bg-[#F5F7FF] transition flex items-start gap-2.5 cursor-pointer"
              @click="onExportPptx('image')"
            >
              <span
                class="mt-0.5 w-4 h-4 rounded-full border flex items-center justify-center shrink-0"
                :class="exportMode === 'image' ? 'border-[#2563EB] bg-[#2563EB] text-white' : 'border-[#D4D4D8]'"
              >
                <svg v-if="exportMode === 'image'" class="w-2.5 h-2.5" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="2">
                  <path d="M2.5 6.2L4.8 8.5L9.5 3.5" stroke-linecap="round" stroke-linejoin="round" />
                </svg>
              </span>
              <span class="min-w-0">
                <span class="block text-[12px] font-semibold text-[#171717]">纯画面原样导出</span>
                <span class="block text-[11px] text-[#71717A] leading-snug mt-0.5">
                  连特殊渐变字体与排版 100% 原封不动，适合直接演讲（不可改字）
                </span>
              </span>
            </button>
          </div>
        </div>
      </div>
    </header>

    <div class="flex-1 flex min-h-0 overflow-hidden pb-2.5 pr-2.5 pl-1">
      <!-- Left: Chat -->
      <section
        class="w-full md:w-[30%] md:min-w-[330px] md:max-w-[400px] shrink-0 overflow-hidden"
        aria-label="智能体对话"
      >
        <ChatPanel
          :pid="pid"
          :user-entries="userEntries"
          :messages="agui.messages"
          :reasoning-text="agui.reasoningText"
          :reasoning-active="agui.reasoningActive"
          :run-active="agui.runActive"
          :last-run-error="agui.lastRunError"
          :mode="mode"
          :models="models"
          :model="model"
          :has-byok="hasByok"
          :loading="isProjectLoading"
          fixed-mode
          @send="sendChat"
          @stop="stop"
          @update="(u: ChatUpdatePayload) => { if (u.model !== undefined) model = u.model }"
        />
      </section>

      <!-- Middle: Lazy-Loaded Thumbnail Rail -->
      <nav
        v-if="hasSlides"
        ref="railEl"
        class="hidden md:flex w-[152px] shrink-0 flex-col gap-2 overflow-y-auto px-1 py-1"
        aria-label="幻灯片缩略图"
      >
        <button
          v-for="page in slideState.total"
          :key="page"
          type="button"
          :data-slide="page"
          :aria-label="`第 ${page} 页`"
          :aria-current="page === current ? 'true' : undefined"
          class="shrink-0 flex items-start gap-1.5 rounded-lg p-1 text-left transition cursor-pointer"
          :class="page === current ? 'bg-white shadow-[0_0_0_2px_#4B83F6]' : 'hover:bg-[#EFEFF2]'"
          @click="go(page)"
        >
          <span
            class="w-5 shrink-0 text-center text-[12px] tabular-nums pt-5"
            :class="page === current ? 'font-semibold text-[#2563EB]' : 'text-[#71717A]'"
          >
            {{ page }}
          </span>
          <div class="rounded-[4px] overflow-hidden border border-[#E6E6EA] pointer-events-none">
            <SlideFrame
              :pid="pid"
              :page="page"
              :width="THUMB_WIDTH"
              :reload-key="reloadTick"
              :load="thumbLoaded(page)"
              :interactive="false"
              :label="`第 ${page} 页缩略图`"
            />
          </div>
        </button>
      </nav>

      <!-- Right: Current Slide + Speaker Notes + Single-Slide Optimize -->
      <section
        class="hidden md:flex flex-1 min-w-0 flex-col rounded-[18px] bg-white overflow-hidden transition-all"
        :class="
          agui.runActive
            ? 'border-[1.5px] border-[#4B83F6] shadow-[0_0_0_3px_rgba(75,131,246,0.08)]'
            : 'border border-[#E6E6EA] shadow-[0_2px_12px_rgba(0,0,0,0.02)]'
        "
        aria-label="幻灯片预览"
      >
        <template v-if="indexExists">
          <div class="h-11 px-4 flex items-center justify-between gap-3 shrink-0">
            <span class="text-[14px] font-semibold truncate">{{ currentTitle || "幻灯片" }}</span>
            <div class="flex items-center gap-2 shrink-0">
              <button
                v-if="hasSlides"
                type="button"
                :disabled="agui.runActive"
                class="h-7 px-2.5 rounded-lg text-[12px] font-medium border border-[#E6E6EA] bg-white hover:border-[#2563EB] hover:text-[#2563EB] text-[#52525B] disabled:opacity-40 disabled:cursor-not-allowed transition whitespace-nowrap"
                title="仅让智能体优化当前这一页的排版与层级"
                @click="onOptimizeCurrentSlide"
              >
                优化本页
              </button>
              <span v-if="hasSlides" class="text-[12px] text-[#71717A] tabular-nums">共 {{ slideState.total }} 页</span>
            </div>
          </div>

          <div
            ref="stageBodyEl"
            class="flex-1 min-h-0 flex items-center justify-center p-4 bg-[#F4F4F5]"
          >
            <SlideFrame
              v-if="mainWidth > 0"
              ref="mainFrame"
              :pid="pid"
              :page="current"
              :width="mainWidth"
              :reload-key="reloadTick"
              label="幻灯片当前页"
              class="shadow-[0_2px_12px_rgba(0,0,0,0.08)] rounded-[4px] overflow-hidden"
              @state="onFrameState"
            />
          </div>

          <!-- Collapsible Speaker Notes Panel (exported into PPTX slide notes) -->
          <div v-if="notesOpen && hasSlides" class="px-4 py-2.5 border-t border-[#EFEFF2] bg-[#FAFAFB] shrink-0">
            <div class="flex items-center justify-between mb-1.5">
              <label for="slide-speaker-note" class="text-[11.5px] font-medium text-[#52525B]">
                第 {{ current }} 页演讲者备注（自动保存在本地，导出 PPTX 时写入备注栏）
              </label>
            </div>
            <textarea
              id="slide-speaker-note"
              v-model="currentNote"
              rows="2"
              placeholder="在此输入本页讲解要点…"
              class="w-full resize-none rounded-lg border border-[#E4E4E7] bg-white px-3 py-2 text-[12.5px] text-[#171717] placeholder:text-[#A1A1AA] focus:border-[#171717] focus:outline-none"
            />
          </div>

          <div class="h-11 px-3 flex items-center justify-between gap-2 shrink-0 border-t border-[#F4F4F6]">
            <button
              v-if="hasSlides"
              type="button"
              class="h-7 px-2.5 rounded-lg text-[12px] transition whitespace-nowrap inline-flex items-center gap-1.5"
              :class="notesOpen ? 'bg-[#EFEFF2] text-[#171717] font-medium' : 'text-[#71717A] hover:text-[#171717] hover:bg-[#F4F4F5]'"
              @click="notesOpen = !notesOpen"
            >
              <span>演讲者备注</span>
              <span v-if="currentNote.trim()" class="w-1.5 h-1.5 rounded-full bg-[#2563EB]"></span>
            </button>
            <span v-else></span>

            <div class="flex items-center gap-1">
              <button
                type="button"
                aria-label="上一页"
                title="上一页"
                :disabled="!hasSlides || current <= 1"
                class="h-8 w-8 rounded-lg flex items-center justify-center transition disabled:opacity-35 disabled:cursor-not-allowed text-[#52525B] hover:bg-[#EAEAEF] hover:text-[#171717]"
                @click="go(current - 1)"
              >
                <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                  <path stroke-linecap="round" stroke-linejoin="round" d="M15 6l-6 6 6 6" />
                </svg>
              </button>
              <span class="min-w-[64px] text-center text-[12px] text-[#52525B] tabular-nums">{{ pageCountText }}</span>
              <button
                type="button"
                aria-label="下一页"
                title="下一页"
                :disabled="!hasSlides || current >= slideState.total"
                class="h-8 w-8 rounded-lg flex items-center justify-center transition disabled:opacity-35 disabled:cursor-not-allowed text-[#52525B] hover:bg-[#EAEAEF] hover:text-[#171717]"
                @click="go(current + 1)"
              >
                <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                  <path stroke-linecap="round" stroke-linejoin="round" d="M9 6l6 6-6 6" />
                </svg>
              </button>
            </div>
          </div>
        </template>

        <div
          v-else-if="isProjectLoading || probing"
          role="status"
          aria-live="polite"
          aria-label="正在加载幻灯片"
          class="flex-1 flex flex-col"
        >
          <div class="h-[2px] w-full bg-[#F1F1F4] overflow-hidden shrink-0">
            <div class="h-full bg-[#6393F8] rounded-full atoms-indeterminate"></div>
          </div>
          <div class="flex-1 flex flex-col items-center justify-center p-8 gap-5">
            <div class="w-full max-w-[520px] aspect-[16/9] rounded-xl border border-[#ECECEF] atoms-shimmer"></div>
            <div class="inline-flex items-center gap-2 text-[13px] text-[#71717A]">
              <span
                class="w-4 h-4 rounded-full border-2 border-[#E4E4E7] border-t-[#6393F8] animate-spin shrink-0"
                aria-hidden="true"
              ></span>
              <span>{{ isProjectLoading ? "正在加载项目…" : "正在加载幻灯片…" }}</span>
            </div>
          </div>
        </div>

        <div v-else class="flex-1 flex items-center justify-center text-[13px] text-[#8E8E93]">
          {{ placeholder }}
        </div>
      </section>
    </div>

    <!-- Fullscreen Presenter Mode Overlay -->
    <Teleport to="body">
      <div
        v-if="presenting"
        class="fixed inset-0 z-50 bg-[#0B0B0D] text-white flex flex-col items-center justify-between p-5"
        role="dialog"
        aria-modal="true"
        aria-label="演讲模式"
      >
        <div class="w-full max-w-[1280px] flex items-center justify-between gap-4 shrink-0">
          <span class="text-[13px] text-white/75 truncate">
            {{ detail?.project.name || "幻灯片演示" }}<template v-if="currentTitle"> · {{ currentTitle }}</template>
          </span>
          <button
            type="button"
            class="h-8 px-3 rounded-lg bg-white/10 hover:bg-white/20 text-[12px] text-white transition"
            @click="closePresenter"
          >
            退出演讲 (Esc)
          </button>
        </div>

        <div class="flex-1 min-h-0 w-full flex items-center justify-center py-3">
          <SlideFrame
            ref="presentFrame"
            :pid="pid"
            :page="current"
            :width="presentWidth"
            :reload-key="reloadTick"
            label="演讲模式当前页"
            class="shadow-[0_18px_60px_rgba(0,0,0,0.55)] rounded-[6px] overflow-hidden"
            @state="onPresentFrameState"
          />
        </div>

        <div class="w-full max-w-[1280px] flex items-center justify-between gap-4 shrink-0">
          <p class="text-[12px] text-white/65 truncate max-w-[65%]">
            {{ currentNote.trim() ? `备注：${currentNote.trim()}` : "使用 ← / → / 空格键翻页" }}
          </p>
          <div class="flex items-center gap-2 shrink-0">
            <button
              type="button"
              :disabled="current <= 1"
              class="h-8 px-3 rounded-lg bg-white/10 hover:bg-white/20 disabled:opacity-30 text-[12px] transition"
              @click="go(current - 1)"
            >
              上一页
            </button>
            <span class="text-[12px] tabular-nums text-white/85 min-w-[56px] text-center">
              {{ current }} / {{ slideState.total }}
            </span>
            <button
              type="button"
              :disabled="current >= slideState.total"
              class="h-8 px-3 rounded-lg bg-white/10 hover:bg-white/20 disabled:opacity-30 text-[12px] transition"
              @click="go(current + 1)"
            >
              下一页
            </button>
          </div>
        </div>
      </div>
    </Teleport>

    <ApiConfigModal :models="models" />
  </div>
</template>
