<script setup lang="ts">
import { computed, ref, watch } from "vue";

import { ApiError, probeGateway } from "../api";
import { validateByokDraft } from "../byok";
import { useByokStore } from "../stores/byok";
import type { GatewayStatus } from "../types";

const props = defineProps<{
  models?: string[];
}>();

const byok = useByokStore();

const baseUrl = ref("");
const apiKey = ref("");
const model = ref("");
const showKey = ref(false);
const error = ref("");
const testing = ref(false);
const probeResult = ref<GatewayStatus | null>(null);

const PRESETS = [
  { label: "Anthropic 官方", url: "https://api.anthropic.com" },
  { label: "Docker 宿主网关", url: "http://host.docker.internal:8080" },
];

const envBaseUrl = computed(() => (byok.envConfig?.base_url ?? "").trim().replace(/\/+$/, ""));
const envHasKey = computed(() => Boolean(byok.envConfig?.api_key_configured));
const envModel = computed(() => (byok.envConfig?.default_model ?? "").trim());
const normalizedInputBaseUrl = computed(() => baseUrl.value.trim().replace(/\/+$/, ""));
const usingEnvKey = computed(
  () => !byok.configured && envHasKey.value && !apiKey.value.trim(),
);
const canToggleReveal = computed(() => apiKey.value.length > 0);
const baseUrlMatchesEnv = computed(
  () => Boolean(envBaseUrl.value) && normalizedInputBaseUrl.value === envBaseUrl.value,
);

function hydrateFieldsFromStore() {
  if (byok.configured && byok.config) {
    baseUrl.value = byok.config.base_url;
    apiKey.value = byok.config.token;
    model.value = byok.config.model ?? "";
  } else {
    baseUrl.value = envBaseUrl.value;
    // 绝不把服务端 .env 中的真实 API Key 写入 DOM、内存或浏览器控制台
    apiKey.value = "";
    model.value = envModel.value;
  }
}

watch(
  () => byok.modalOpen,
  (open) => {
    if (open) {
      hydrateFieldsFromStore();
      showKey.value = false;
      error.value = "";
      probeResult.value = null;
      testing.value = false;
    }
  },
  { immediate: true },
);

watch(
  () => byok.envConfig,
  () => {
    if (byok.modalOpen && !byok.configured) {
      if (!baseUrl.value.trim() && envBaseUrl.value) baseUrl.value = envBaseUrl.value;
      if (!model.value.trim() && envModel.value) model.value = envModel.value;
    }
  },
);

watch(apiKey, (val) => {
  if (!val) showKey.value = false;
});

watch(baseUrl, () => {
  probeResult.value = null;
});

function applyPreset(url: string) {
  baseUrl.value = url;
  error.value = "";
  probeResult.value = null;
}

async function testConnection() {
  const trimmed = baseUrl.value.trim();
  if (!/^https?:\/\/.+/i.test(trimmed)) {
    error.value = "请先填写有效的 http:// 或 https:// Base URL";
    probeResult.value = null;
    return;
  }
  error.value = "";
  probeResult.value = null;
  testing.value = true;
  try {
    probeResult.value = await probeGateway(trimmed);
  } catch (e) {
    probeResult.value = {
      configured: true,
      reachable: false,
      detail: e instanceof ApiError ? `探测请求失败（${e.status}）` : "无法连接后端探测接口",
    };
  } finally {
    testing.value = false;
  }
}

function onSubmit() {
  const trimmedUrl = baseUrl.value.trim();
  const trimmedKey = apiKey.value.trim();

  // 未填写新 Key 时：若保留了 .env 默认地址且 .env 已配置 Key，则继续使用服务端 .env 配置
  if (!trimmedKey && envHasKey.value) {
    if (baseUrlMatchesEnv.value || !trimmedUrl) {
      byok.clear();
      error.value = "";
      byok.closeModal();
      return;
    }
    error.value = "修改了 API 地址，请同时填写新的 API Key（为防凭证泄露，不会将 .env 中的 Key 发送到新地址）";
    return;
  }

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
  baseUrl.value = envBaseUrl.value;
  apiKey.value = "";
  model.value = envModel.value;
  showKey.value = false;
  error.value = "";
  probeResult.value = null;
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
              默认读取服务端 <code class="font-mono text-[12px]">.env</code>（API Key 仅留在服务端，不会传给浏览器或控制台）。你也可在此填写自定义配置覆盖（仅存当前浏览器 sessionStorage）。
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
            <div class="flex items-center gap-2">
              <input
                id="atoms-api-url"
                v-model="baseUrl"
                type="url"
                autocomplete="off"
                spellcheck="false"
                placeholder="Base URL（如 https://your-gateway/v1）"
                class="flex-1 min-w-0 rounded-xl border border-[#E4E4E7] bg-[#FAFAFA] px-3.5 py-2.5 text-[14px] text-[#171717] placeholder:text-[#A1A1AA] focus:bg-white focus:border-[#171717] focus:outline-none transition"
              />
              <button
                type="button"
                class="h-[42px] px-3 rounded-xl border border-[#E4E4E7] bg-white hover:border-[#171717] text-[12.5px] font-medium text-[#27272A] disabled:opacity-50 transition whitespace-nowrap shrink-0"
                :disabled="testing || !baseUrl.trim()"
                @click="testConnection"
              >
                {{ testing ? "探测中…" : "测试连接" }}
              </button>
            </div>
            <p class="text-[11.5px] text-[#71717A] leading-relaxed">
              容器内访问宿主机请用 <code class="font-mono text-[11px]">host.docker.internal:&lt;端口&gt;</code>（而非 <code class="font-mono text-[11px]">127.0.0.1</code>）。出于 SSRF 防护，后端默认拒绝探测回环/内网地址，自托管调试需设 <code class="font-mono text-[11px]">ATOMS_ALLOW_PRIVATE_GATEWAY_PROBE=1</code>。
            </p>
            <div
              v-if="probeResult"
              role="status"
              class="rounded-xl px-3 py-2 text-[12px] border"
              :class="
                probeResult.reachable
                  ? 'bg-[#ECFDF5] border-[#BBF7D0] text-[#15803D]'
                  : 'bg-[#FEF2F2] border-[#FECACA] text-[#B91C1C]'
              "
            >
              {{ probeResult.reachable ? "连接可达" : "连接不可达" }}<span v-if="probeResult.detail">：{{ probeResult.detail }}</span>
            </div>
          </div>

          <div class="space-y-1.5">
            <div class="flex items-center justify-between gap-2">
              <label for="atoms-api-key" class="text-[13px] font-medium text-[#27272A] block">
                API Key / Token
              </label>
              <span
                v-if="byok.configured"
                class="text-[11px] font-medium px-2 py-0.5 rounded-md bg-[#EFF6FF] text-[#2563EB]"
              >
                当前使用自定义覆盖
              </span>
              <span
                v-else-if="envHasKey"
                class="text-[11px] font-medium px-2 py-0.5 rounded-md bg-[#ECFDF5] text-[#15803D]"
              >
                已从 .env 加载（已加密隐藏）
              </span>
            </div>
            <div class="relative">
              <input
                id="atoms-api-key"
                v-model="apiKey"
                :type="showKey && canToggleReveal ? 'text' : 'password'"
                autocomplete="new-password"
                spellcheck="false"
                :placeholder="
                  envHasKey && !byok.configured
                    ? '••••••••••••••••（已加密隐藏，输入新值可覆盖）'
                    : 'sk-ant-...'
                "
                class="w-full rounded-xl border border-[#E4E4E7] bg-[#FAFAFA] pl-3.5 pr-11 py-2.5 text-[14px] font-mono text-[#171717] placeholder:font-sans placeholder:text-[#71717A] focus:bg-white focus:border-[#171717] focus:outline-none transition"
              />
              <button
                type="button"
                :disabled="!canToggleReveal"
                :title="canToggleReveal ? (showKey ? '隐藏输入内容' : '显示输入内容') : '.env 密钥受保护，不可查看明文'"
                :aria-label="showKey ? '隐藏 API Key' : '显示 API Key'"
                class="absolute right-2 top-1/2 -translate-y-1/2 h-8 w-8 rounded-lg flex items-center justify-center text-[#71717A] hover:text-[#171717] hover:bg-[#F4F4F5] disabled:opacity-35 disabled:cursor-not-allowed transition"
                @click="canToggleReveal && (showKey = !showKey)"
              >
                <svg v-if="showKey && canToggleReveal" class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
                  <path stroke-linecap="round" stroke-linejoin="round" d="M3 3l18 18M10.58 10.58a2 2 0 002.83 2.83M9.88 4.24A10.94 10.94 0 0112 4c5 0 9.27 3.11 11 7.5a11.72 11.72 0 01-4.16 5.19M6.61 6.61A11.73 11.73 0 001 11.5C2.73 15.89 7 19 12 19a10.94 10.94 0 004.12-.8" />
                </svg>
                <svg v-else class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
                  <path stroke-linecap="round" stroke-linejoin="round" d="M2.04 12.32a1 1 0 010-.64C3.42 7.51 7.36 4.5 12 4.5s8.58 3.01 9.96 7.18a1 1 0 010 .64C20.58 16.49 16.64 19.5 12 19.5S3.42 16.49 2.04 12.32z" />
                  <circle cx="12" cy="12" r="3" />
                </svg>
              </button>
            </div>
            <p v-if="usingEnvKey" class="text-[11.5px] text-[#71717A] leading-relaxed">
              留空将持续使用服务端 <code class="font-mono text-[11px]">.env</code> 中的密钥；前端与控制台均无法读取明文。
            </p>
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
              {{ envHasKey ? "恢复 .env 默认" : "清除配置" }}
            </button>
            <span v-else class="text-[12px] text-[#A1A1AA]">
              {{ envHasKey ? "默认使用服务端 .env" : "仅存当前会话" }}
            </span>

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
