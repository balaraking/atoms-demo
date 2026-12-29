<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useRouter } from "vue-router";

import { ApiError, createProject } from "../api";
import { readByok } from "../byok";
import type { AgentProfile } from "../data/agents";
import {
  buildTemplateSubmissionMessage,
  STARTER_CHIPS,
  type ShowcaseTemplate,
  type StarterChip,
  type TemplateAttachment,
} from "../data/templates";
import { applyMention, filterMentionAgents, findActiveMention, type ActiveMention } from "../mentions";
import { projectPath } from "../projectPath";
import { VIDEO_NOTICE } from "../slides/home";
import { useByokStore } from "../stores/byok";
import { usePendingStore } from "../stores/pending";
import { useProjectTitlesStore } from "../stores/projectTitles";
import { useWorkspaceStore } from "../stores/workspace";
import type { Mode } from "../types";
import MentionPicker from "./MentionPicker.vue";

const props = defineProps<{
  models: string[];
}>();

const emit = defineEmits<{
  created: [];
  openSlides: [];
  openGames: [];
}>();

const router = useRouter();
const pending = usePendingStore();
const byok = useByokStore();
const projectTitles = useProjectTitlesStore();
const workspace = useWorkspaceStore();

const prompt = ref("");
const projectName = ref("");
const attachedTemplate = ref<TemplateAttachment | null>(null);
const showNameRow = ref(false);
const mode = ref<Mode>("engineer");
const model = ref("");
const modeMenuOpen = ref(false);
const submitting = ref(false);
const error = ref("");
const textareaEl = ref<HTMLTextAreaElement | null>(null);
const modeMenuEl = ref<HTMLElement | null>(null);
const videoModalOpen = ref(false);
const activeMention = ref<ActiveMention | null>(null);
const mentionIndex = ref(0);

const ENGINEER_PLACEHOLDERS = [
  "请 Alex 构建一个 Web 应用。",
  "请 Alex 做一个可交互的番茄钟与任务看板。",
  "请 Alex 开发一个清爽的个人作品集网站。",
  "请 Alex 做一个支持键盘操作的数字合并小游戏。",
  "请 Alex 设计一个数据可视化仪表盘。",
  "请 Alex 构建一个支持本地保存的待办清单。",
] as const;

const TEAM_PLACEHOLDERS = [
  "告诉 Mike 你的目标，或输入 @ 指定团队成员（如 @iris 调研竞品、@emma 梳理 PRD）。",
  "请 Mike 统筹团队，从零规划并开发一款 SaaS 官网。",
  "让 @emma 输出需求文档，再由 @bob 设计架构、@alex 完成开发。",
  "让 @iris 做竞品调研，@sarah 给出 SEO 优化建议。",
] as const;

const placeholderIdx = ref(0);
let placeholderTimer: ReturnType<typeof setInterval> | null = null;

const activePlaceholders = computed(() =>
  mode.value === "team" ? TEAM_PLACEHOLDERS : ENGINEER_PLACEHOLDERS,
);
const currentPlaceholder = computed(
  () => activePlaceholders.value[placeholderIdx.value % activePlaceholders.value.length],
);

const mentionEnabled = computed(() => mode.value === "team" || mode.value === "engineer");
const mentionCandidates = computed(() =>
  activeMention.value ? filterMentionAgents(activeMention.value.query) : [],
);
const mentionOpen = computed(() => mentionEnabled.value && activeMention.value !== null);

function syncMention() {
  if (!mentionEnabled.value) {
    activeMention.value = null;
    return;
  }
  const el = textareaEl.value;
  const caret = el?.selectionStart ?? prompt.value.length;
  const found = findActiveMention(prompt.value, caret);
  const queryChanged = found?.query !== activeMention.value?.query;
  activeMention.value = found;
  if (queryChanged || !found) {
    mentionIndex.value = 0;
  }
}

function onPromptKeyup(e: KeyboardEvent) {
  if (["ArrowDown", "ArrowUp", "Enter", "Tab", "Escape"].includes(e.key)) return;
  syncMention();
}

function selectMention(agent: AgentProfile) {
  if (!activeMention.value) return;
  const res = applyMention(prompt.value, activeMention.value, agent.id);
  prompt.value = res.text;
  activeMention.value = null;
  mentionIndex.value = 0;
  nextTick(() => {
    const el = textareaEl.value;
    if (el) {
      el.focus();
      el.setSelectionRange(res.caret, res.caret);
    }
  });
}

function onPromptKeydown(e: KeyboardEvent) {
  if (mentionOpen.value) {
    const count = mentionCandidates.value.length;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (count > 0) mentionIndex.value = (mentionIndex.value + 1) % count;
      return;
    }
    if (e.key === "ArrowUp") {
      e.preventDefault();
      if (count > 0) mentionIndex.value = (mentionIndex.value - 1 + count) % count;
      return;
    }
    if ((e.key === "Enter" || e.key === "Tab") && count > 0) {
      e.preventDefault();
      selectMention(mentionCandidates.value[mentionIndex.value]);
      return;
    }
    if (e.key === "Escape") {
      e.preventDefault();
      activeMention.value = null;
      return;
    }
  }
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    submit();
  }
}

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

function setPromptText(text: string, targetMode?: Mode) {
  prompt.value = text;
  if (targetMode) mode.value = targetMode;
  error.value = "";
  textareaEl.value?.focus();
}

function applyTemplate(tpl: ShowcaseTemplate) {
  attachedTemplate.value = {
    id: tpl.id,
    title: tpl.title,
    image: tpl.image,
  };
  prompt.value = tpl.prompt;
  mode.value = tpl.mode;
  error.value = "";
  nextTick(() => {
    textareaEl.value?.focus();
  });
}

function clearAttachedTemplate() {
  attachedTemplate.value = null;
}

function applyChip(chip: StarterChip) {
  if (chip.icon === "slides") {
    emit("openSlides");
    return;
  }
  if (chip.icon === "game") {
    emit("openGames");
    return;
  }
  if (chip.icon === "video") {
    videoModalOpen.value = true;
    return;
  }
  setPromptText(chip.prompt, chip.mode);
}

function selectMode(nextMode: Mode) {
  mode.value = nextMode;
  modeMenuOpen.value = false;
  activeMention.value = null;
}

function onDocClick(ev: MouseEvent) {
  if (modeMenuOpen.value && modeMenuEl.value && !modeMenuEl.value.contains(ev.target as Node)) {
    modeMenuOpen.value = false;
  }
}

function closeVideoModal() {
  videoModalOpen.value = false;
}

function onDocKeydown(ev: KeyboardEvent) {
  if (ev.key === "Escape" && videoModalOpen.value) {
    ev.preventDefault();
    closeVideoModal();
  }
}

function startPlaceholderRotation() {
  if (placeholderTimer) return;
  const prefersReduced =
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (prefersReduced) return;
  placeholderTimer = setInterval(() => {
    if (prompt.value.length > 0) return;
    placeholderIdx.value = (placeholderIdx.value + 1) % activePlaceholders.value.length;
  }, 3200);
}

watch(mode, () => {
  placeholderIdx.value = 0;
});

onMounted(() => {
  document.addEventListener("click", onDocClick);
  document.addEventListener("keydown", onDocKeydown);
  startPlaceholderRotation();
});
onBeforeUnmount(() => {
  document.removeEventListener("click", onDocClick);
  document.removeEventListener("keydown", onDocKeydown);
  if (placeholderTimer) {
    clearInterval(placeholderTimer);
    placeholderTimer = null;
  }
});

async function submit() {
  const message = prompt.value.trim();
  if (!message || submitting.value) return;
  submitting.value = true;
  error.value = "";
  try {
    const selectedModel = byok.configured && byok.config?.model ? byok.config.model : model.value || null;
    const finalMessage = buildTemplateSubmissionMessage(message, attachedTemplate.value);
    const customName = projectName.value.trim();
    const shouldAutoTitle = !customName;
    const project = await createProject({
      name: customName || undefined,
      auto_title: shouldAutoTitle,
      mode: mode.value,
      model: selectedModel,
      workspace_id: workspace.activeId,
    });
    if (shouldAutoTitle) {
      void projectTitles.startAutoTitle(project.id, {
        message,
        mode: mode.value,
        model: selectedModel,
        byok: readByok(),
      });
    }
    pending.set(project.id, finalMessage);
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
  applyTemplate,
  clearAttachedTemplate,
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
      <div v-if="mentionOpen" class="absolute left-3 right-3 top-full mt-2 z-40">
        <MentionPicker
          :agents="mentionCandidates"
          :active-index="mentionIndex"
          @hover="mentionIndex = $event"
          @select="selectMention"
        />
      </div>

      <div class="px-5 pt-4 pb-2">
        <!-- Attached Template Reference Image Preview (模板选中后的参考图) -->
        <div
          v-if="attachedTemplate"
          class="mb-3 inline-flex items-center gap-3 max-w-full rounded-2xl border border-[#E6E6EA] bg-[#FAFAFB] p-2 pr-3"
        >
          <img
            :src="attachedTemplate.image"
            :alt="attachedTemplate.title"
            class="w-[82px] h-[52px] rounded-xl object-cover border border-[#E4E4E7] shrink-0"
          />
          <div class="min-w-0">
            <div class="text-[11px] font-medium text-[#71717A]">参考模板图片</div>
            <div class="text-[13.5px] font-semibold text-[#171717] truncate max-w-[260px]">
              {{ attachedTemplate.title }}
            </div>
          </div>
          <button
            type="button"
            aria-label="移除参考模板图片"
            title="移除参考图"
            class="ml-1 h-6 w-6 rounded-full flex items-center justify-center text-[#71717A] hover:text-[#171717] hover:bg-[#ECECEF] transition shrink-0"
            @click="clearAttachedTemplate"
          >
            <svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <path stroke-linecap="round" stroke-linejoin="round" d="M6 6l12 12M18 6L6 18" />
            </svg>
          </button>
        </div>

        <div class="relative">
          <Transition
            mode="out-in"
            enter-active-class="transition-all duration-300 ease-out"
            enter-from-class="opacity-0 translate-y-1"
            enter-to-class="opacity-100 translate-y-0"
            leave-active-class="transition-all duration-250 ease-in"
            leave-from-class="opacity-100 translate-y-0"
            leave-to-class="opacity-0 -translate-y-1"
          >
            <span
              v-if="!prompt"
              :key="`${mode}-${placeholderIdx}`"
              aria-hidden="true"
              class="pointer-events-none select-none absolute inset-x-0 top-0 text-[15px] leading-[1.6] text-[#9CA3AF]"
            >
              {{ currentPlaceholder }}
            </span>
          </Transition>

          <textarea
            ref="textareaEl"
            v-model="prompt"
            rows="3"
            aria-label="输入应用构建想法"
            class="relative w-full resize-none bg-transparent text-[15px] leading-[1.6] text-[#171717] focus:outline-none min-h-[86px]"
            @input="syncMention"
            @click="syncMention"
            @keyup="onPromptKeyup"
            @blur="activeMention = null"
            @keydown="onPromptKeydown"
          />
        </div>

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
            placeholder="可选，留空由 AI 自动总结标题"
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

          <!-- Mode Dropdown (mirrors 构建 v) -->
          <div ref="modeMenuEl" class="relative">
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
                  <div class="text-[12px] text-[#71717A] mt-0.5">Alex 单兵直出，复杂需求自动切团队协作</div>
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
                  <div class="text-[12px] text-[#71717A] mt-0.5">Mike 统筹 8 位专家协作（支持 @ 选人）</div>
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

    <!-- Error feedback if creation fails -->
    <div
      v-if="error"
      role="alert"
      class="mt-3 mx-auto max-w-[710px] rounded-xl bg-[#FEF2F2] border border-[#FECACA] px-4 py-2.5 text-[13px] text-[#B91C1C]"
    >
      {{ error }}
    </div>

    <!-- Quick Starter Chips Row (幻灯片 / 游戏 / 视频) -->
    <div class="mt-5 flex flex-wrap items-center justify-center gap-3">
      <button
        v-for="chip in STARTER_CHIPS"
        :key="chip.id"
        type="button"
        class="group cursor-pointer inline-flex items-center gap-2 px-4 py-2 rounded-full border border-[#E4E4E7] bg-white text-[13px] font-medium text-[#3F3F46] shadow-[0_1px_2px_rgba(0,0,0,0.03)] transition-all duration-200 ease-out will-change-transform hover:-translate-y-1 hover:scale-[1.03] hover:text-[#171717] active:translate-y-0 active:scale-[0.98] focus-visible:outline-none focus-visible:-translate-y-1 focus-visible:ring-2 focus-visible:ring-[#171717]/15 motion-reduce:transition-none motion-reduce:hover:transform-none whitespace-nowrap"
        :class="
          chip.icon === 'slides'
            ? 'hover:border-[#93C5FD] hover:bg-[#F5F9FF] hover:shadow-[0_10px_22px_-6px_rgba(37,99,235,0.24),0_4px_10px_-4px_rgba(24,24,27,0.08)] focus-visible:border-[#93C5FD]'
            : chip.icon === 'game'
              ? 'hover:border-[#C4B5FD] hover:bg-[#F8F5FF] hover:shadow-[0_10px_22px_-6px_rgba(124,58,237,0.24),0_4px_10px_-4px_rgba(24,24,27,0.08)] focus-visible:border-[#C4B5FD]'
              : 'hover:border-[#FDA4AF] hover:bg-[#FFF5F6] hover:shadow-[0_10px_22px_-6px_rgba(225,29,72,0.22),0_4px_10px_-4px_rgba(24,24,27,0.08)] focus-visible:border-[#FDA4AF]'
        "
        @click="applyChip(chip)"
      >
        <!-- Slides icon -->
        <svg
          v-if="chip.icon === 'slides'"
          class="w-4 h-4 text-[#52525B] transition-all duration-200 ease-out group-hover:text-[#2563EB] group-hover:scale-110 group-hover:-rotate-6 motion-reduce:transition-none"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="1.75"
        >
          <rect x="3" y="4" width="18" height="13" rx="2" />
          <path stroke-linecap="round" d="M8 20h8M12 17v3" />
          <polygon points="10.5 8.5 14.5 10.5 10.5 12.5 10.5 8.5" fill="currentColor" stroke="none" />
        </svg>
        <!-- Game icon -->
        <svg
          v-else-if="chip.icon === 'game'"
          class="w-4 h-4 text-[#52525B] transition-all duration-200 ease-out group-hover:text-[#7C3AED] group-hover:scale-110 group-hover:rotate-6 motion-reduce:transition-none"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="1.75"
        >
          <path stroke-linecap="round" stroke-linejoin="round" d="M6 12h4M8 10v4M15.5 11.5h.01M17.5 13.5h.01M6.5 6h11A4.5 4.5 0 0122 10.5v3a4.5 4.5 0 01-4.5 4.5h-1.6a2 2 0 01-1.5-.68l-1.05-1.2a1.8 1.8 0 00-2.7 0l-1.05 1.2a2 2 0 01-1.5.68H6.5A4.5 4.5 0 012 13.5v-3A4.5 4.5 0 016.5 6z" />
        </svg>
        <!-- Video icon -->
        <svg
          v-else
          class="w-4 h-4 text-[#52525B] transition-all duration-200 ease-out group-hover:text-[#E11D48] group-hover:scale-110 group-hover:-rotate-6 motion-reduce:transition-none"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="1.75"
        >
          <rect x="3" y="5" width="18" height="14" rx="2.5" />
          <path stroke-linecap="round" stroke-linejoin="round" d="M10 9.2v5.6l4.8-2.8z" />
        </svg>
        <span>{{ chip.label }}</span>
      </button>
    </div>

    <!-- 视频功能弹窗提示 -->
    <Teleport to="body">
      <div
        v-if="videoModalOpen"
        class="fixed inset-0 z-50 flex items-center justify-center bg-black/30 backdrop-blur-[1px] px-4"
        @click.self="closeVideoModal"
      >
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="video-modal-title"
          class="relative w-full max-w-[380px] rounded-2xl bg-white border border-[#E6E6EA] shadow-[0_20px_60px_rgba(0,0,0,0.14)] p-6 text-center"
        >
          <button
            type="button"
            aria-label="关闭弹窗"
            class="absolute top-3.5 right-3.5 h-8 w-8 rounded-full flex items-center justify-center text-[#71717A] hover:text-[#171717] hover:bg-[#F4F4F5] transition cursor-pointer"
            @click="closeVideoModal"
          >
            <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <path stroke-linecap="round" stroke-linejoin="round" d="M6 6l12 12M18 6L6 18" />
            </svg>
          </button>

          <div class="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-2xl bg-[#F4F4F5] text-[#171717]">
            <svg class="w-6 h-6" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" aria-hidden="true">
              <rect x="3" y="5" width="18" height="14" rx="2.5" />
              <path stroke-linecap="round" stroke-linejoin="round" d="M10 9.2v5.6l4.8-2.8z" />
            </svg>
          </div>

          <h2 id="video-modal-title" class="text-[16px] font-semibold text-[#171717]">
            {{ VIDEO_NOTICE }}
          </h2>
          <p class="mt-2 text-[13px] leading-relaxed text-[#71717A]">
            当前可以先体验应用构建、幻灯片与游戏创作。
          </p>

          <button
            type="button"
            class="mt-5 inline-flex items-center justify-center h-9 w-full rounded-xl bg-[#171717] text-white text-[13.5px] font-medium hover:bg-[#27272A] transition cursor-pointer"
            @click="closeVideoModal"
          >
            知道了
          </button>
        </div>
      </div>
    </Teleport>
  </div>
</template>
