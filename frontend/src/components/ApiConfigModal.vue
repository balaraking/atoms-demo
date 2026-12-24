<script setup lang="ts">
import { ref, watch } from "vue";

import { validateByokDraft } from "../byok";
import { useByokStore } from "../stores/byok";

const props = defineProps<{
  models?: string[];
}>();

const byok = useByokStore();

const baseUrl = ref("");
const apiKey = ref("");
const model = ref("");
const showKey = ref(false);
const error = ref("");

const PRESETS = [
  { label: "Anthropic 官方", url: "https://api.anthropic.com" },
  { label: "本地网关", url: "http://127.0.0.1:8080" },
];

watch(
  () => byok.modalOpen,
  (open) => {
    if (open) {
      baseUrl.value = byok.config?.base_url ?? "";
      apiKey.value = byok.config?.token ?? "";
      model.value = byok.config?.model ?? "";
      showKey.value = false;
      error.value = "";
    }
  },
  { immediate: true },
);

function applyPreset(url: string) {
  baseUrl.value = url;
  error.value = "";
}

function onSubmit() {
  const result = validateByokDraft({
    base_url: baseUrl.value,
    token: apiKey.value,
    model: model.value,
  });
  if (!result.valid || !result.normalized) {
    error.value = result.error;
    return;
  }
  byok.save(result.normalized);
}

function onClear() {
  byok.clear();
  baseUrl.value = "";
  apiKey.value = "";
  model.value = "";
  error.value = "";
  byok.closeModal();
}
</script>

<template>
  <Teleport to="body">
    <div
      v-if="byok.modalOpen"
      class="fixed inset-0 z-50 flex items-center justify-center bg-black/35 backdrop-blur-[2px] p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="api-config-modal-title"
      @click.self="byok.closeModal()"
      @keydown.esc="byok.closeModal()"
    >
      <div
        class="w-full max-w-[460px] rounded-[22px] bg-white border border-[#E6E6EA] shadow-[0_20px_60px_rgba(0,0,0,0.12)] overflow-hidden"
      >
        <div class="flex items-start justify-between gap-4 px-6 pt-6 pb-4 border-b border-[#F1F1F4]">
          <div>
            <h2 id="api-config-modal-title" class="text-[17px] font-semibold text-[#171717] tracking-tight">
              配置 API 与 Key
            </h2>
            <p class="mt-1 text-[13px] text-[#71717A] leading-relaxed">
              Anthropic 协议兼容网关。仅存当前浏览器 sessionStorage，不落服务端数据库；带 Key 的请求不消耗本站 token 预算。
            </p>
          </div>
          <button
            type="button"
            aria-label="关闭 API 配置弹窗"
            class="h-8 w-8 rounded-lg flex items-center justify-center text-[#71717A] hover:text-[#171717] hover:bg-[#F4F4F5] transition shrink-0"
            @click="byok.closeModal()"
          >
            <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <path stroke-linecap="round" stroke-linejoin="round" d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        <form class="px-6 py-5 space-y-4" @submit.prevent="onSubmit">
          <div class="space-y-1.5">
            <div class="flex items-center justify-between gap-2">
              <label for="atoms-api-url" class="text-[13px] font-medium text-[#27272A]">
                API 地址（Base URL）
              </label>
              <div class="flex items-center gap-1.5">
                <button
                  v-for="preset in PRESETS"
                  :key="preset.label"
                  type="button"
                  class="text-[11px] px-2 py-0.5 rounded-md bg-[#F4F4F5] text-[#52525B] hover:bg-[#E4E4E7] hover:text-[#171717] transition whitespace-nowrap"
                  @click="applyPreset(preset.url)"
                >
                  {{ preset.label }}
                </button>
              </div>
            </div>
            <input
              id="atoms-api-url"
              v-model="baseUrl"
              type="url"
              autocomplete="off"
              spellcheck="false"
              placeholder="Base URL（如 https://your-gateway/v1）"
              class="w-full rounded-xl border border-[#E4E4E7] bg-[#FAFAFA] px-3.5 py-2.5 text-[14px] text-[#171717] placeholder:text-[#A1A1AA] focus:bg-white focus:border-[#171717] focus:outline-none transition"
            />
          </div>

          <div class="space-y-1.5">
            <label for="atoms-api-key" class="text-[13px] font-medium text-[#27272A] block">
              API Key / Token
            </label>
            <div class="relative">
              <input
                id="atoms-api-key"
                v-model="apiKey"
                :type="showKey ? 'text' : 'password'"
                autocomplete="off"
                spellcheck="false"
                placeholder="sk-ant-..."
                class="w-full rounded-xl border border-[#E4E4E7] bg-[#FAFAFA] pl-3.5 pr-11 py-2.5 text-[14px] font-mono text-[#171717] placeholder:font-sans placeholder:text-[#A1A1AA] focus:bg-white focus:border-[#171717] focus:outline-none transition"
              />
              <button
                type="button"
                :aria-label="showKey ? '隐藏 API Key' : '显示 API Key'"
                class="absolute right-2 top-1/2 -translate-y-1/2 h-8 w-8 rounded-lg flex items-center justify-center text-[#71717A] hover:text-[#171717] hover:bg-[#F4F4F5] transition"
                @click="showKey = !showKey"
              >
                <svg v-if="showKey" class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
                  <path stroke-linecap="round" stroke-linejoin="round" d="M3 3l18 18M10.58 10.58a2 2 0 002.83 2.83M9.88 4.24A10.94 10.94 0 0112 4c5 0 9.27 3.11 11 7.5a11.72 11.72 0 01-4.16 5.19M6.61 6.61A11.73 11.73 0 001 11.5C2.73 15.89 7 19 12 19a10.94 10.94 0 004.12-.8" />
                </svg>
                <svg v-else class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
                  <path stroke-linecap="round" stroke-linejoin="round" d="M2.04 12.32a1 1 0 010-.64C3.42 7.51 7.36 4.5 12 4.5s8.58 3.01 9.96 7.18a1 1 0 010 .64C20.58 16.49 16.64 19.5 12 19.5S3.42 16.49 2.04 12.32z" />
                  <circle cx="12" cy="12" r="3" />
                </svg>
              </button>
            </div>
          </div>

          <div class="space-y-1.5">
            <label for="atoms-api-model" class="text-[13px] font-medium text-[#27272A] block">
              模型名 <span class="text-[#A1A1AA] font-normal">（可选）</span>
            </label>
            <input
              id="atoms-api-model"
              v-model="model"
              type="text"
              autocomplete="off"
              spellcheck="false"
              placeholder="模型名（可选，留空用默认模型）"
              class="w-full rounded-xl border border-[#E4E4E7] bg-[#FAFAFA] px-3.5 py-2.5 text-[14px] text-[#171717] placeholder:text-[#A1A1AA] focus:bg-white focus:border-[#171717] focus:outline-none transition"
            />
            <div v-if="props.models && props.models.length > 0" class="flex flex-wrap gap-1.5 pt-1">
              <button
                v-for="m in props.models"
                :key="m"
                type="button"
                class="text-[11px] px-2 py-0.5 rounded-md border border-[#E4E4E7] text-[#52525B] hover:border-[#171717] hover:text-[#171717] transition"
                @click="model = m"
              >
                {{ m }}
              </button>
            </div>
          </div>

          <div
            v-if="error"
            role="alert"
            class="rounded-xl bg-[#FEF2F2] border border-[#FECACA] px-3.5 py-2.5 text-[13px] text-[#B91C1C]"
          >
            {{ error }}
          </div>

          <div class="flex items-center justify-between gap-3 pt-2">
            <button
              v-if="byok.configured"
              type="button"
              class="text-[13px] font-medium text-[#DC2626] hover:text-[#B91C1C] px-2 py-2 rounded-lg hover:bg-[#FEF2F2] transition whitespace-nowrap"
              @click="onClear"
            >
              清除配置
            </button>
            <span v-else class="text-[12px] text-[#A1A1AA]">仅存当前会话</span>

            <div class="flex items-center gap-2">
              <button
                type="button"
                class="px-4 py-2 rounded-xl text-[13px] font-medium text-[#52525B] hover:text-[#171717] hover:bg-[#F4F4F5] transition whitespace-nowrap"
                @click="byok.closeModal()"
              >
                取消
              </button>
              <button
                type="submit"
                class="px-4 py-2 rounded-xl text-[13px] font-semibold text-white bg-[#171717] hover:bg-[#27272A] transition whitespace-nowrap"
              >
                保存
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  </Teleport>
</template>
