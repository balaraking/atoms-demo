<script setup lang="ts">
import { nextTick, onMounted, ref, watch } from "vue";

const props = withDefaults(
  defineProps<{
    src: string;
    alt: string;
    imgClass?: string;
    wrapperClass?: string;
    loading?: "eager" | "lazy";
    decoding?: "async" | "sync" | "auto";
    draggable?: boolean;
    dark?: boolean;
  }>(),
  {
    imgClass: "w-full h-full object-cover",
    wrapperClass: "relative w-full h-full overflow-hidden",
    loading: "lazy",
    decoding: "async",
    draggable: true,
    dark: false,
  },
);

const imgEl = ref<HTMLImageElement | null>(null);
const loaded = ref(false);
const failed = ref(false);

function syncCompleteState() {
  const el = imgEl.value;
  if (el && el.complete) {
    if (el.naturalWidth > 0) {
      loaded.value = true;
      failed.value = false;
    }
  }
}

function onLoad() {
  loaded.value = true;
  failed.value = false;
}

function onError() {
  loaded.value = false;
  failed.value = true;
}

watch(
  () => props.src,
  async () => {
    loaded.value = false;
    failed.value = false;
    await nextTick();
    syncCompleteState();
  },
);

onMounted(() => {
  syncCompleteState();
});
</script>

<template>
  <!-- relative 必须写在容器自身上：占位层与加载失败态都是 absolute inset-0，
       容器不是定位元素时会以更外层的定位祖先为基准，撑满那一整块区域 -->
  <span class="block relative" :class="wrapperClass" :data-loaded="loaded ? 'true' : 'false'">
    <span
      v-if="!loaded && !failed"
      aria-hidden="true"
      class="absolute inset-0 transition-opacity duration-300"
      :class="dark ? 'atoms-shimmer-dark' : 'atoms-shimmer'"
    ></span>

    <span
      v-else-if="failed"
      aria-hidden="true"
      class="absolute inset-0 flex items-center justify-center"
      :class="dark ? 'bg-[#1F1F23] text-[#71717A]' : 'bg-[#F4F4F6] text-[#A1A1AA]'"
    >
      <svg class="w-6 h-6" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6">
        <rect x="3" y="5" width="18" height="14" rx="2.5" />
        <circle cx="8.5" cy="10" r="1.5" />
        <path stroke-linecap="round" stroke-linejoin="round" d="M21 16l-5-5-4.5 4.5L9 13l-6 6" />
      </svg>
    </span>

    <img
      ref="imgEl"
      :src="src"
      :alt="alt"
      :loading="loading"
      :decoding="decoding"
      :draggable="draggable"
      :class="[imgClass, loaded ? 'opacity-100' : 'opacity-0']"
      class="transition-[opacity,transform] duration-300"
      @load="onLoad"
      @error="onError"
    />
  </span>
</template>
