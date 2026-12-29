<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";

import type { Project } from "../types";

const props = defineProps<{
  project: Project;
}>();

const VIRTUAL_W = 1280;
const VIRTUAL_H = 800;

const containerEl = ref<HTMLElement | null>(null);
const containerWidth = ref(360);
const previewAvailable = ref(props.project.has_preview === true);
const probing = ref(props.project.has_preview === undefined);
const iframeLoaded = ref(false);
const isLoadingThumb = computed(
  () => probing.value || (previewAvailable.value && !iframeLoaded.value),
);

let ro: ResizeObserver | null = null;
let probeAbort: AbortController | null = null;

const previewUrl = computed(() => {
  const base = `/preview/${encodeURIComponent(props.project.id)}/`;
  const v = encodeURIComponent(props.project.updated_at || props.project.created_at || "");
  return v ? `${base}?v=${v}` : base;
});

const scaleStyle = computed(() => {
  const s = Math.max(0.1, containerWidth.value / VIRTUAL_W);
  return {
    width: `${VIRTUAL_W}px`,
    height: `${VIRTUAL_H}px`,
    transform: `scale(${s})`,
  };
});

async function resolveAvailability() {
  if (probeAbort) {
    probeAbort.abort();
    probeAbort = null;
  }
  iframeLoaded.value = false;
  if (props.project.has_preview === true) {
    probing.value = false;
    previewAvailable.value = true;
    return;
  }
  if (props.project.has_preview === false) {
    probing.value = false;
    previewAvailable.value = false;
    return;
  }
  // 兼容旧版未返回 has_preview 的接口：用轻量 HEAD 探测首屏产物是否存在
  probing.value = true;
  const controller = new AbortController();
  probeAbort = controller;
  try {
    const res = await fetch(`/preview/${encodeURIComponent(props.project.id)}/`, {
      method: "HEAD",
      signal: controller.signal,
    });
    if (!controller.signal.aborted) {
      previewAvailable.value = res.ok;
    }
  } catch {
    if (!controller.signal.aborted) {
      previewAvailable.value = false;
    }
  } finally {
    if (!controller.signal.aborted) {
      probing.value = false;
    }
  }
}

watch(
  () => [props.project.id, props.project.has_preview, props.project.updated_at],
  () => {
    void resolveAvailability();
  },
);

onMounted(() => {
  if (containerEl.value) {
    containerWidth.value = containerEl.value.clientWidth || 360;
    if (typeof ResizeObserver !== "undefined") {
      ro = new ResizeObserver((entries) => {
        const w = entries[0]?.contentRect.width;
        if (w && w > 0) containerWidth.value = w;
      });
      ro.observe(containerEl.value);
    }
  }
  void resolveAvailability();
});

onBeforeUnmount(() => {
  ro?.disconnect();
  probeAbort?.abort();
});
</script>

<template>
  <div
    ref="containerEl"
    class="aspect-[16/10] w-full bg-[#FAFAFB] relative overflow-hidden flex items-center justify-center"
  >
    <!-- Shimmer Backdrop while probing or loading live preview -->
    <div
      v-if="isLoadingThumb"
      class="absolute inset-0 atoms-shimmer"
      aria-hidden="true"
    ></div>

    <!-- Fallback / Loading Atoms Emblem (shows spinner ring when actively loading a preview) -->
    <div
      class="relative w-12 h-12 rounded-full flex items-center justify-center transition"
      :class="[
        previewAvailable && iframeLoaded ? 'opacity-0' : 'opacity-100',
        isLoadingThumb ? 'bg-white/80 shadow-[0_1px_4px_rgba(0,0,0,0.04)]' : 'bg-[#E5E5EA]/90 group-hover:scale-[1.03]',
      ]"
      aria-hidden="true"
    >
      <span
        v-if="isLoadingThumb"
        class="absolute -inset-0.5 rounded-full border-2 border-[#E4E4E7] border-t-[#6393F8] animate-spin"
      ></span>
      <svg
        class="w-7 h-7"
        :class="isLoadingThumb ? 'text-[#A1A1AA]' : 'text-[#FAFAFB]'"
        viewBox="0 0 24 24"
        fill="currentColor"
      >
        <circle cx="9.2" cy="9.2" r="3.4" />
        <circle cx="15.4" cy="14.8" r="2.5" />
        <circle cx="15.8" cy="8.4" r="1.6" />
      </svg>
    </div>

    <!-- Live Scaled First-Screen Artifact Preview when workspace index.html exists -->
    <iframe
      v-if="previewAvailable"
      :src="previewUrl"
      :title="`${project.name} 预览缩略图`"
      sandbox="allow-scripts"
      loading="lazy"
      tabindex="-1"
      scrolling="no"
      class="absolute top-0 left-0 origin-top-left border-0 bg-white pointer-events-none select-none transition-opacity duration-300"
      :class="iframeLoaded ? 'opacity-100' : 'opacity-0'"
      :style="scaleStyle"
      @load="iframeLoaded = true"
    />

    <slot />
  </div>
</template>
