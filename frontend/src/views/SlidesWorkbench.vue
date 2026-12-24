<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useRouter } from "vue-router";

import ApiConfigModal from "../components/ApiConfigModal.vue";
import ChatPanel from "../components/ChatPanel.vue";
import SlideFrame from "../components/slides/SlideFrame.vue";
import { usePreviewReload } from "../composables/usePreviewReload";
import { useProjectRun } from "../composables/useProjectRun";
import { wantedPage, type SlidesState } from "../slides/messages";
import { useAguiStore } from "../stores/agui";
import { useByokStore } from "../stores/byok";

/**
 * 幻灯片工作台 /s/:pid：左侧对话 + 中间缩略图栏 + 右侧当前页。
 * 页面内容在沙箱 iframe 里，页数与当前页由预览服务注入的桥接脚本通过消息告知（见 slides/messages.ts）。
 */
const props = defineProps<{ pid: string }>();

const THUMB_WIDTH = 120;
/** 只加载与当前页相距不超过这么多页的缩略图 */
const THUMB_REACH = 2;
const FALLBACK_WIDTH = 960;
const STAGE_PADDING = 32;

const router = useRouter();
const agui = useAguiStore();
const byok = useByokStore();
const hasByok = computed(() => byok.configured);

const { detail, userEntries, mode, model, models, loadError, sendChat, stop } = useProjectRun(
  props.pid,
  { fixedMode: "slides" },
);
const { reloadTick } = usePreviewReload();

const slideState = ref<SlidesState>({ current: 0, total: 0, titles: [] });
/** 用户想看的页 */
const current = ref(1);
/** 用户是否翻过页：翻过就停在那一页，否则每次都跟到最新一页 */
const userNavigated = ref(false);
/** 本次会话里是否见到 index.html 落地（运行中 detail 还没刷新时也能显示预览） */
const seenIndex = ref(false);
const mainFrame = ref<InstanceType<typeof SlideFrame> | null>(null);
const stageBodyEl = ref<HTMLElement | null>(null);
const railEl = ref<HTMLElement | null>(null);
const mainWidth = ref(0);
let resizeObserver: ResizeObserver | null = null;

const hasSlides = computed(() => slideState.value.total > 0);
const indexExists = computed(
  () => seenIndex.value || Boolean(detail.value?.files.includes("index.html")),
);
const currentTitle = computed(() => slideState.value.titles[current.value - 1] ?? "");
const placeholder = computed(() =>
  agui.runActive ? "正在生成幻灯片…" : "在左侧输入需求，开始生成幻灯片",
);
/** 有页面时显示「当前 / 总数」；运行结束仍没识别到页面时按普通网页算 1 页；运行中还没识别到则不显示 */
const pageCountText = computed(() => {
  if (hasSlides.value) return `${slideState.value.current} / ${slideState.value.total}`;
  return agui.runActive ? "" : "1 / 1";
});

watch(
  () => agui.filesChanged,
  (changed) => {
    if (changed.includes("index.html")) seenIndex.value = true;
  },
);

/** 主预览每次报告状态时对齐一次：页面显示的页与想看的页不一致，就让页面跳过去。 */
function onFrameState(state: SlidesState) {
  slideState.value = state;
  const wanted = wantedPage(userNavigated.value, current.value, state.total);
  if (state.current !== wanted) {
    mainFrame.value?.goTo(wanted);
  } else {
    current.value = state.current;
  }
}

function go(page: number) {
  if (!hasSlides.value) return;
  userNavigated.value = true;
  current.value = wantedPage(true, page, slideState.value.total);
  mainFrame.value?.goTo(current.value);
}

function onKey(e: KeyboardEvent) {
  const target = e.target as HTMLElement | null;
  if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) {
    return;
  }
  if (e.key === "ArrowRight" || e.key === "PageDown") {
    e.preventDefault();
    go(current.value + 1);
  } else if (e.key === "ArrowLeft" || e.key === "PageUp") {
    e.preventDefault();
    go(current.value - 1);
  }
}

/** 主预览按 16:9 铺满可用区域（留出内边距） */
function measure() {
  const el = stageBodyEl.value;
  if (!el) return;
  const width = el.clientWidth - STAGE_PADDING;
  const height = el.clientHeight - STAGE_PADDING;
  if (width <= 0 || height <= 0) return;
  mainWidth.value = Math.floor(Math.min(width, (height * 16) / 9));
}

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
  return Math.abs(page - current.value) <= THUMB_REACH;
}

onMounted(() => {
  window.addEventListener("keydown", onKey);
  if (!mainWidth.value) mainWidth.value = FALLBACK_WIDTH;
});
onBeforeUnmount(() => {
  window.removeEventListener("keydown", onKey);
  resizeObserver?.disconnect();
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
        <h1 class="text-[14px] font-semibold truncate">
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

        <button
          type="button"
          class="h-8 px-3 rounded-full text-[12px] font-medium border transition whitespace-nowrap"
          :class="
            hasByok
              ? 'bg-[#ECFDF5] border-[#BBF7D0] text-[#15803D] hover:bg-[#DCFCE7]'
              : 'bg-white border-[#3B82F6]/45 text-[#2563EB] hover:bg-[#EFF6FF]'
          "
          @click="byok.openModal()"
        >
          {{ hasByok ? `API · ${byok.hostLabel}` : "配置 API Key" }}
        </button>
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
          fixed-mode
          @send="sendChat"
          @stop="stop"
          @update="(u: any) => { if (u.model !== undefined) model = u.model }"
        />
      </section>

      <!-- Middle: Thumbnail Rail -->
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
          class="shrink-0 flex items-start gap-1.5 rounded-lg p-1 text-left transition"
          :class="page === current ? 'bg-white shadow-[0_0_0_2px_#4B83F6]' : 'hover:bg-[#EFEFF2]'"
          @click="go(page)"
        >
          <span
            class="w-5 shrink-0 text-center text-[12px] tabular-nums pt-5"
            :class="page === current ? 'font-semibold text-[#2563EB]' : 'text-[#71717A]'"
          >
            {{ page }}
          </span>
          <div class="rounded-[4px] overflow-hidden border border-[#E6E6EA]">
            <SlideFrame
              :pid="pid"
              :page="page"
              :width="THUMB_WIDTH"
              :reload-key="reloadTick"
              :load="thumbLoaded(page)"
              :label="`第 ${page} 页缩略图`"
            />
          </div>
        </button>
      </nav>

      <!-- Right: Current Slide -->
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
            <span v-if="hasSlides" class="text-[12px] text-[#71717A] shrink-0">共 {{ slideState.total }} 页</span>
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

          <div class="h-11 px-3 flex items-center justify-end gap-1 shrink-0">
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
        </template>

        <div v-else class="flex-1 flex items-center justify-center text-[13px] text-[#8E8E93]">
          {{ placeholder }}
        </div>
      </section>
    </div>

    <ApiConfigModal :models="models" />
  </div>
</template>
