<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useRouter } from "vue-router";

import { ApiError, createProject, type BudgetInfo } from "../api";
import { STARTER_CHIPS, type StarterChip } from "../data/templates";
import { projectPath } from "../projectPath";
import {
  SLIDES_PLACEHOLDER,
  SLIDE_STYLES,
  VIDEO_NOTICE,
  buildSlidesFirstMessage,
  type SlideStyleId,
} from "../slides/home";
import { useByokStore } from "../stores/byok";
import { usePendingStore } from "../stores/pending";
import type { GatewayStatus, Mode } from "../types";

const props = defineProps<{
  models: string[];
  gateway: GatewayStatus | null;
  budget: BudgetInfo | null;
}>();

const emit = defineEmits<{
  created: [];
  /** 首页是否处于幻灯片状态（每次变化时发出，首页据此切换标题） */
  slides: [active: boolean];
}>();

const router = useRouter();
const pending = usePendingStore();
const byok = useByokStore();

const prompt = ref("");
const projectName = ref("");
const showNameRow = ref(false);
const mode = ref<Mode>("engineer");
const model = ref("");
const modeMenuOpen = ref(false);
const subBarDismissed = ref(false);
const submitting = ref(false);
const error = ref("");
const textareaEl = ref<HTMLTextAreaElement | null>(null);
const modeMenuEl = ref<HTMLElement | null>(null);
const slidesActive = ref(false);
const slidesStyle = ref<SlideStyleId | null>(null);
const notice = ref("");
let noticeTimer: ReturnType<typeof setTimeout> | null = null;

const NOTICE_MS = 3000;

watch(slidesActive, (active) => emit("slides", active));

watch(
  () => props.models,
  (list) => {
    if (!model.value && list.length > 0) {
      model.value = list[0];
    }
  },
  { immediate: true },
);

const effectiveModelLabel = computed(() => {
  if (byok.configured && byok.config?.model) return byok.config.model;
  if (model.value) return model.value;
  return "默认模型";
});

const needsApiAttention = computed(() => {
  if (byok.configured) return false;
  if (props.budget?.exhausted) return true;
  if (props.gateway && !props.gateway.reachable) return true;
  return false;
});

const subBarText = computed(() => {
  if (byok.configured) {
    const modelSuffix = byok.config?.model ? ` · ${byok.config.model}` : "";
    return `已连接自定义 API · ${byok.hostLabel}${modelSuffix}`;
  }
  if (props.budget?.exhausted) {
    return "今日默认额度已用完，请配置你自己的 API 与 Key 继续构建";
  }
  if (props.gateway && !props.gateway.reachable) {
    return props.gateway.configured
      ? `默认网关暂不可达，请配置你的 API 与 Key`
      : "配置你的 API 地址与 Key，无需登录即可开始构建";
  }
  return "配置你的 API 网关与 Key（支持 Anthropic 兼容协议）";
});

function setPromptText(text: string, targetMode?: Mode) {
  prompt.value = text;
  if (targetMode) mode.value = targetMode;
  slidesActive.value = false;
  error.value = "";
  textareaEl.value?.focus();
}

function applyChip(chip: StarterChip) {
  if (chip.icon === "slides") {
    slidesActive.value = !slidesActive.value;
    error.value = "";
    textareaEl.value?.focus();
    return;
  }
  if (chip.icon === "video") {
    notice.value = VIDEO_NOTICE;
    if (noticeTimer) clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => {
      notice.value = "";
    }, NOTICE_MS);
    return;
  }
  setPromptText(chip.prompt, chip.mode);
}

function toggleSlidesStyle(id: SlideStyleId) {
  slidesStyle.value = slidesStyle.value === id ? null : id;
}

function selectMode(nextMode: Mode) {
  mode.value = nextMode;
  modeMenuOpen.value = false;
}

function onDocClick(ev: MouseEvent) {
  if (modeMenuOpen.value && modeMenuEl.value && !modeMenuEl.value.contains(ev.target as Node)) {
    modeMenuOpen.value = false;
  }
}

onMounted(() => document.addEventListener("click", onDocClick));
onBeforeUnmount(() => {
  document.removeEventListener("click", onDocClick);
  if (noticeTimer) clearTimeout(noticeTimer);
});

async function submit() {
  const message = prompt.value.trim();
  if (!message || submitting.value) return;
  submitting.value = true;
  error.value = "";
  try {
    const isSlides = slidesActive.value;
    const selectedModel = byok.configured && byok.config?.model ? byok.config.model : model.value || null;
    const project = await createProject({
      name: projectName.value.trim() || message.slice(0, 20),
      mode: isSlides ? "slides" : mode.value,
      model: selectedModel,
    });
    pending.set(
      project.id,
      isSlides ? buildSlidesFirstMessage(message, slidesStyle.value) : message,
    );
    emit("created");
    router.push(projectPath(project));
  } catch (e) {
    error.value = e instanceof ApiError ? `创建失败（${e.status}），请确认后端服务已启动` : "无法连接到服务端，请确认后端已运行";
  } finally {
    submitting.value = false;
  }
}

defineExpose({
  setPromptText,
  focusInput: () => textareaEl.value?.focus(),
});
</script>

<template>
  <div class="w-full max-w-[740px] mx-auto">
    <!-- Main Composer Card -->
    <form
      class="relative z-10 rounded-[22px] bg-white border border-[#E6E6EA] shadow-[0_4px_24px_rgba(0,0,0,0.03)] focus-within:border-[#CFCFD8] focus-within:shadow-[0_8px_32px_rgba(0,0,0,0.05)] transition"
      @submit.prevent="submit"
    >
      <div class="px-5 pt-4 pb-2">
        <textarea
          ref="textareaEl"
          v-model="prompt"
          rows="3"
          aria-label="输入应用构建想法"
          class="w-full resize-none bg-transparent text-[15px] leading-[1.6] text-[#171717] placeholder:text-[#9CA3AF] focus:outline-none min-h-[86px]"
          :placeholder="
            slidesActive
              ? SLIDES_PLACEHOLDER
              : mode === 'team'
                ? '请智能体团队协作构建一个 Web 应用。'
                : '请Alex构建一个Web应用。'
          "
          @keydown.enter.exact.prevent="submit"
        />

        <!-- Optional Project Name Inline Row -->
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

      <!-- Bottom Action Row inside Composer -->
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

          <span
            v-if="projectName.trim() && !showNameRow"
            class="text-[12px] text-[#71717A] truncate max-w-[180px]"
          >
            名称：{{ projectName.trim() }}
          </span>
        </div>

        <!-- Right controls: Mode dropdown, Model selector, Submit button -->
        <div class="flex items-center gap-2 shrink-0">
          <!-- Model selector (only when backend has models list and no BYOK override) -->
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
            class="hidden sm:inline-flex items-center h-8 max-w-[172px] rounded-lg px-2 text-[12px] text-[#71717A] hover:bg-[#F4F4F5] hover:text-[#171717] transition"
            :title="`当前模型：${effectiveModelLabel}（点击修改）`"
            @click="byok.openModal()"
          >
            <span class="truncate">{{ effectiveModelLabel }}</span>
          </button>

          <!-- Mode Dropdown (mirrors 构建 v)；幻灯片状态固定为幻灯片模式，不显示 -->
          <div v-if="!slidesActive" ref="modeMenuEl" class="relative">
            <button
              type="button"
              aria-haspopup="menu"
              :aria-expanded="modeMenuOpen"
              class="inline-flex items-center gap-1 h-8 px-2.5 rounded-lg text-[13px] font-medium text-[#27272A] hover:bg-[#F4F4F5] transition whitespace-nowrap"
              @click.stop="modeMenuOpen = !modeMenuOpen"
            >
              <span>{{ mode === "engineer" ? "构建" : "团队构建" }}</span>
              <svg class="w-3.5 h-3.5 text-[#71717A]" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <path stroke-linecap="round" stroke-linejoin="round" d="M6 9l6 6 6-6" />
              </svg>
            </button>

            <div
              v-if="modeMenuOpen"
              role="menu"
              class="absolute right-0 bottom-full mb-2 w-[250px] rounded-2xl bg-white border border-[#E6E6EA] shadow-[0_12px_36px_rgba(0,0,0,0.09)] p-1.5 z-30"
            >
              <button
                type="button"
                role="menuitem"
                class="w-full text-left px-3 py-2.5 rounded-xl transition flex items-start justify-between gap-2"
                :class="mode === 'engineer' ? 'bg-[#F4F4F5]' : 'hover:bg-[#FAFAFA]'"
                @click="selectMode('engineer')"
              >
                <div>
                  <div class="text-[13px] font-semibold text-[#171717]">构建 · Engineer</div>
                  <div class="text-[12px] text-[#71717A] mt-0.5">Alex 单兵直出，响应更快</div>
                </div>
                <svg
                  v-if="mode === 'engineer'"
                  class="w-4 h-4 text-[#171717] shrink-0 mt-0.5"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2.2"
                >
                  <path stroke-linecap="round" stroke-linejoin="round" d="M5 13l4 4L19 7" />
                </svg>
              </button>

              <button
                type="button"
                role="menuitem"
                class="w-full text-left px-3 py-2.5 rounded-xl transition flex items-start justify-between gap-2 mt-0.5"
                :class="mode === 'team' ? 'bg-[#F4F4F5]' : 'hover:bg-[#FAFAFA]'"
                @click="selectMode('team')"
              >
                <div>
                  <div class="text-[13px] font-semibold text-[#171717]">团队构建 · Team</div>
                  <div class="text-[12px] text-[#71717A] mt-0.5">Mike / Emma / Bob / Alex 协作</div>
                </div>
                <svg
                  v-if="mode === 'team'"
                  class="w-4 h-4 text-[#171717] shrink-0 mt-0.5"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2.2"
                >
                  <path stroke-linecap="round" stroke-linejoin="round" d="M5 13l4 4L19 7" />
                </svg>
              </button>
            </div>
          </div>

          <!-- Quick API Config Icon Trigger -->
          <button
            type="button"
            aria-label="配置 API 与 Key"
            :title="byok.configured ? `已配置 API（${byok.hostLabel}）` : '配置 API 与 Key'"
            class="h-8 w-8 rounded-full flex items-center justify-center transition shrink-0"
            :class="
              byok.configured
                ? 'text-[#15803D] bg-[#ECFDF5] hover:bg-[#DCFCE7]'
                : 'text-[#52525B] hover:text-[#171717] hover:bg-[#F4F4F5]'
            "
            @click="byok.openModal()"
          >
            <svg class="w-[16px] h-[16px]" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9">
              <path stroke-linecap="round" stroke-linejoin="round" d="M15 7a4 4 0 11-7.54 1.88L3 13.34V17h3.66l1.34-1.34V14h1.66l1.52-1.52A4 4 0 0115 7z" />
            </svg>
          </button>

          <!-- Circular Send Button (matches reference ↑ circle) -->
          <button
            type="submit"
            aria-label="开始构建"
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

    <!-- Connected Sub-Bar directly under Composer (mirrors "将你的工具连接到 Atoms") -->
    <div
      v-if="!subBarDismissed"
      class="mx-auto max-w-[710px] -mt-[1px] rounded-b-[18px] border border-t-0 px-4 py-2.5 flex items-center justify-between gap-3 transition"
      :class="
        needsApiAttention
          ? 'bg-[#FFFBEB] border-[#FDE68A]'
          : 'bg-white/85 border-[#ECECEF]'
      "
    >
      <button
        type="button"
        class="flex items-center gap-2.5 min-w-0 flex-1 text-left group"
        @click="byok.openModal()"
      >
        <svg
          class="w-4 h-4 shrink-0"
          :class="
            byok.configured
              ? 'text-[#15803D]'
              : needsApiAttention
                ? 'text-[#B45309]'
                : 'text-[#52525B]'
          "
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="1.8"
        >
          <path stroke-linecap="round" stroke-linejoin="round" d="M12 22v-5M9 8V2M15 8V2M18 8v5a6 6 0 01-12 0V8h12z" />
        </svg>
        <span
          class="text-[13px] truncate"
          :class="
            needsApiAttention
              ? 'text-[#92400E] font-medium'
              : 'text-[#52525B] group-hover:text-[#171717]'
          "
        >
          {{ subBarText }}
        </span>
      </button>

      <div class="flex items-center gap-2 shrink-0">
        <button
          type="button"
          class="text-[12px] font-medium px-2.5 py-1 rounded-lg transition whitespace-nowrap"
          :class="
            byok.configured
              ? 'text-[#15803D] bg-[#ECFDF5] hover:bg-[#DCFCE7]'
              : needsApiAttention
                ? 'text-[#92400E] bg-[#FEF3C7] hover:bg-[#FDE68A]'
                : 'text-[#27272A] bg-[#F4F4F5] hover:bg-[#E4E4E7]'
          "
          @click="byok.openModal()"
        >
          {{ byok.configured ? "修改配置" : "配置 API" }}
        </button>

        <button
          type="button"
          aria-label="隐藏 API 提示条"
          class="h-6 w-6 rounded-md flex items-center justify-center text-[#A1A1AA] hover:text-[#52525B] hover:bg-black/5 transition"
          @click="subBarDismissed = true"
        >
          <svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <path stroke-linecap="round" stroke-linejoin="round" d="M6 18L18 6M6 6l12 12" />
          </svg>
        </button>
      </div>
    </div>

    <!-- Error feedback if creation fails -->
    <div
      v-if="error"
      role="alert"
      class="mt-3 mx-auto max-w-[710px] rounded-xl bg-[#FEF2F2] border border-[#FECACA] px-4 py-2.5 text-[13px] text-[#B91C1C]"
    >
      {{ error }}
    </div>

    <!-- Quick Starter Chips Row (幻灯片 / 游戏 / 视频) -->
    <div class="mt-5 flex flex-wrap items-center justify-center gap-2.5">
      <button
        v-for="chip in STARTER_CHIPS"
        :key="chip.id"
        type="button"
        :aria-pressed="chip.icon === 'slides' && slidesActive"
        class="inline-flex items-center gap-2 px-4 py-2 rounded-full border text-[13px] font-medium transition whitespace-nowrap"
        :class="
          chip.icon === 'slides' && slidesActive
            ? 'bg-[#EEF2FF] border-[#BFDBFE] text-[#2563EB]'
            : 'bg-white border-[#ECECEF] text-[#3F3F46] hover:border-[#D4D4D8] hover:text-[#171717] hover:bg-[#FCFCFD] shadow-[0_1px_2px_rgba(0,0,0,0.02)]'
        "
        @click="applyChip(chip)"
      >
        <!-- Slides icon -->
        <svg v-if="chip.icon === 'slides'" class="w-4 h-4 text-[#52525B]" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75">
          <rect x="3" y="4" width="18" height="13" rx="2" />
          <path stroke-linecap="round" d="M8 20h8M12 17v3" />
          <polygon points="10.5 8.5 14.5 10.5 10.5 12.5 10.5 8.5" fill="currentColor" stroke="none" />
        </svg>
        <!-- Game icon -->
        <svg v-else-if="chip.icon === 'game'" class="w-4 h-4 text-[#52525B]" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75">
          <path stroke-linecap="round" stroke-linejoin="round" d="M6 12h4M8 10v4M15.5 11.5h.01M17.5 13.5h.01M6.5 6h11A4.5 4.5 0 0122 10.5v3a4.5 4.5 0 01-4.5 4.5h-1.6a2 2 0 01-1.5-.68l-1.05-1.2a1.8 1.8 0 00-2.7 0l-1.05 1.2a2 2 0 01-1.5.68H6.5A4.5 4.5 0 012 13.5v-3A4.5 4.5 0 016.5 6z" />
        </svg>
        <!-- Video icon -->
        <svg v-else class="w-4 h-4 text-[#52525B]" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75">
          <rect x="3" y="5" width="18" height="14" rx="2.5" />
          <path stroke-linecap="round" stroke-linejoin="round" d="M10 9.2v5.6l4.8-2.8z" />
        </svg>
        <span>{{ chip.label }}</span>
      </button>
    </div>

    <!-- 幻灯片状态：可选的视觉风格（单选，可取消） -->
    <div v-if="slidesActive" class="mt-3 flex flex-wrap items-center justify-center gap-2">
      <span class="text-[13px] text-[#71717A]">风格：</span>
      <button
        v-for="style in SLIDE_STYLES"
        :key="style.id"
        type="button"
        :aria-pressed="slidesStyle === style.id"
        class="px-3 py-1 rounded-full border text-[12px] font-medium transition"
        :class="
          slidesStyle === style.id
            ? 'bg-[#171717] border-[#171717] text-white'
            : 'bg-white border-[#ECECEF] text-[#52525B] hover:border-[#D4D4D8] hover:text-[#171717]'
        "
        @click="toggleSlidesStyle(style.id)"
      >
        {{ style.label }}
      </button>
    </div>

    <!-- 轻提示（如：视频功能后期支持） -->
    <div
      v-if="notice"
      role="status"
      class="mt-3 mx-auto max-w-[710px] rounded-xl bg-white border border-[#ECECEF] px-4 py-2.5 text-[13px] text-[#52525B] text-center"
    >
      {{ notice }}
    </div>
  </div>
</template>
