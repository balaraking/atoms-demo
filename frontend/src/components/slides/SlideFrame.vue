<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";

import { goToMessage, parseFrameState, type SlidesState } from "../../slides/messages";

/**
 * 一个按 1280×720 设计尺寸渲染、再用 CSS transform 等比缩小的沙箱预览。
 * 主预览与缩略图共用：缩略图只是宽度更小、且只在自己那一页上加载。
 *
 * 翻页不靠改 src（那会整页重新加载），而是给页面发 goTo 消息；
 * src 只在（重新）加载的那一刻按当时的 page 取值。
 */
const props = withDefaults(
  defineProps<{
    pid: string;
    page: number;
    /** 显示宽度（CSS 像素），高度按 16:9 推算 */
    width: number;
    /** 变化即重新加载 */
    reloadKey?: number | string;
    /** 为 false 时不加载（用于缩略图懒加载） */
    load?: boolean;
    /** 为 false 时屏蔽 iframe 内部指针事件（用于左侧缩略图，让点击直达按钮） */
    interactive?: boolean;
    label?: string;
  }>(),
  { reloadKey: 0, load: true, interactive: true, label: "幻灯片预览" },
);

const emit = defineEmits<{ state: [state: SlidesState] }>();

const DESIGN_WIDTH = 1280;
const DESIGN_HEIGHT = 720;

const iframeEl = ref<HTMLIFrameElement | null>(null);
const src = ref<string | undefined>(undefined);
const frameLoaded = ref(false);

watch(
  () => [props.reloadKey, props.load, props.pid],
  () => {
    frameLoaded.value = false;
    src.value = props.load ? `/preview/${props.pid}/#${props.page}` : undefined;
  },
  { immediate: true },
);

const boxStyle = computed(() => ({
  width: `${props.width}px`,
  height: `${(props.width * DESIGN_HEIGHT) / DESIGN_WIDTH}px`,
}));

const frameStyle = computed(() => ({
  width: `${DESIGN_WIDTH}px`,
  height: `${DESIGN_HEIGHT}px`,
  border: "0",
  transformOrigin: "0 0",
  transform: `scale(${props.width / DESIGN_WIDTH})`,
}));

function onMessage(event: MessageEvent) {
  const state = parseFrameState(event, iframeEl.value?.contentWindow ?? null);
  if (state) emit("state", state);
}

/** 让页面跳到第 page 页（页面尚未加载完时消息会丢失，调用方以页面回传的状态为准重发）。 */
function goTo(page: number) {
  iframeEl.value?.contentWindow?.postMessage(goToMessage(page), "*");
}

onMounted(() => window.addEventListener("message", onMessage));
onBeforeUnmount(() => window.removeEventListener("message", onMessage));

defineExpose({ goTo });
</script>

<template>
  <div class="relative overflow-hidden bg-white" :style="boxStyle">
    <div
      v-if="!frameLoaded"
      aria-hidden="true"
      class="absolute inset-0 z-10 atoms-shimmer flex flex-col items-center justify-center gap-2.5"
    >
      <template v-if="width >= 260">
        <span class="w-5 h-5 rounded-full border-2 border-[#D4D4D8] border-t-[#6393F8] animate-spin"></span>
        <span class="text-[12px] text-[#71717A]">正在加载幻灯片…</span>
      </template>
    </div>

    <iframe
      v-if="load"
      ref="iframeEl"
      :key="`${pid}:${reloadKey}`"
      :src="src"
      :title="label"
      sandbox="allow-scripts allow-forms allow-pointer-lock"
      class="block transition-opacity duration-300"
      :class="[!interactive ? 'pointer-events-none' : '', frameLoaded ? 'opacity-100' : 'opacity-0']"
      :style="frameStyle"
      @load="frameLoaded = true"
    ></iframe>
  </div>
</template>
