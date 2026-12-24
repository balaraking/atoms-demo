<script setup lang="ts">
import { computed, ref, watch } from "vue";

import { readByok } from "../byok";
import { buildChatRows } from "../chatRows";
import { useAguiStore, type ChatMessage } from "../stores/agui";
import { useByokStore } from "../stores/byok";
import type { Mode } from "../types";
import MessageBubble from "./MessageBubble.vue";

const props = defineProps<{
  pid: string;
  userEntries: { key: number; text: string; turn?: number }[];
  messages: ChatMessage[];
  reasoningText: string;
  reasoningActive: boolean;
  runActive: boolean;
  lastRunError: string | null;
  mode: Mode;
  models: string[];
  model: string;
  hasByok: boolean;
  /** 模式固定（如幻灯片工作台）：隐藏 Engineer / Team 切换 */
  fixedMode?: boolean;
}>();

const emit = defineEmits<{
  send: [payload: { message: string; mode: Mode; model: string | null; byok?: any }];
  stop: [];
  update: [payload: { mode?: "engineer" | "team"; model?: string }];
}>();

const agui = useAguiStore();
const byok = useByokStore();

const input = ref("");
const listEl = ref<HTMLElement | null>(null);
const showOptions = ref(false);
const stepsExpanded = ref(true);
const showAllSteps = ref(false);
const bannerDismissed = ref(false);

function currentByok(): any | undefined {
  return readByok();
}

const chatRows = computed(() => buildChatRows(props.userEntries, props.messages));

/** 提炼工作区工具/阶段步骤，用于在对话流中以参考图样式展示（只读，不改动 agui 逻辑） */
const toolSteps = computed(() =>
  agui.terminalEvents.filter((e) => e.kind === "tool" || e.kind === "stage" || e.kind === "cage"),
);

const visibleToolSteps = computed(() =>
  showAllSteps.value ? toolSteps.value : toolSteps.value.slice(-3),
);

const hiddenStepCount = computed(() =>
  Math.max(0, toolSteps.value.length - visibleToolSteps.value.length),
);

const activeAgentLabel = computed(() => {
  const last = [...props.messages].reverse().find((m) => m.agent);
  if (last?.agent) {
    return last.agent.charAt(0).toUpperCase() + last.agent.slice(1);
  }
  return props.mode === "team" ? "Mike" : "Alex";
});

function formatStepLabel(label: string): string {
  return label.replace(/^[⚙▶■📝🚫]\s*/, "");
}

function submit() {
  const text = input.value.trim();
  if (!text || props.runActive) return;
  input.value = "";
  bannerDismissed.value = false;
  emit("send", {
    message: text,
    mode: props.mode,
    model: props.model || null,
    byok: currentByok(),
  });
}

watch(
  () => [
    props.messages.length,
    props.messages.at(-1)?.text,
    props.userEntries.length,
    props.reasoningText,
    toolSteps.value.length,
  ],
  () => {
    requestAnimationFrame(() => {
      listEl.value?.scrollTo({ top: listEl.value.scrollHeight });
    });
  },
);
</script>

<template>
  <div class="h-full flex flex-col bg-[#F7F7F8]">
    <!-- Floating Progress Pill when building (mirrors "持续构建" top bar in reference) -->
    <div v-if="runActive && !bannerDismissed" class="px-3.5 pt-2 shrink-0">
      <div
        class="rounded-2xl bg-white/95 border border-[#E6E6EA] shadow-[0_2px_10px_rgba(0,0,0,0.03)] px-3.5 py-2 flex items-center justify-between gap-3"
      >
        <div class="flex items-center gap-2 min-w-0">
          <span class="text-[13px] font-medium text-[#171717] truncate">
            {{ mode === "slides" ? "制作幻灯片" : "持续构建" }}
          </span>
          <span class="text-[12px] text-[#71717A] truncate">
            {{ mode === "slides" ? "Alex 制作中" : mode === "team" ? "Team 协作中" : "Alex 构建中" }}
          </span>
        </div>
        <div class="flex items-center gap-2.5 shrink-0">
          <div class="w-10 h-2 rounded-full bg-[#E4E4E7] overflow-hidden">
            <div class="h-full w-2/3 rounded-full bg-[#3B82F6] animate-pulse"></div>
          </div>
          <span v-if="toolSteps.length > 0" class="text-[12px] text-[#52525B] tabular-nums">
            {{ toolSteps.length }} 步
          </span>
          <button
            type="button"
            aria-label="关闭构建进度条"
            class="h-5 w-5 rounded flex items-center justify-center text-[#8E8E93] hover:text-[#171717]"
            @click="bannerDismissed = true"
          >
            <svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <path stroke-linecap="round" stroke-linejoin="round" d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>
      </div>
    </div>

    <!-- Messages + Inline Step Timeline -->
    <div ref="listEl" class="flex-1 overflow-y-auto px-4 py-4 space-y-5">
      <div
        v-if="chatRows.length === 0 && !runActive && !lastRunError"
        class="pt-8 px-2 text-center space-y-2"
      >
        <p class="text-[14px] font-medium text-[#3F3F46]">开始与智能体对话</p>
        <p class="text-[12px] text-[#8E8E93] leading-relaxed">
          {{
            mode === "slides"
              ? "描述你想制作的幻灯片，右侧会实时展示生成的页面。"
              : "输入你想构建或修改的功能，右侧会实时展示代码文件与沙箱预览。"
          }}
        </p>
      </div>

      <template v-for="row in chatRows" :key="row.kind + row.key">
        <MessageBubble v-if="row.kind === 'user'" role="user" :text="row.text" />
        <MessageBubble
          v-else
          role="assistant"
          :agent="row.agent"
          :text="row.text"
          :streaming="Boolean(row.streaming) && runActive"
        />
      </template>

      <!-- Collapsible Tool/Activity Steps Timeline (matches "已处理N步" + file/command cards) -->
      <div v-if="toolSteps.length > 0" class="pl-8 space-y-2">
        <button
          type="button"
          class="inline-flex items-center gap-1.5 text-[12px] font-medium text-[#52525B] hover:text-[#171717] transition"
          :aria-expanded="stepsExpanded"
          @click="stepsExpanded = !stepsExpanded"
        >
          <svg class="w-3.5 h-3.5 text-[#52525B]" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <circle cx="12" cy="12" r="9" />
            <path stroke-linecap="round" stroke-linejoin="round" d="M8.5 12.5l2.2 2.2 4.8-5" />
          </svg>
          <span class="tabular-nums">已处理 {{ toolSteps.length }} 步</span>
          <svg
            class="w-3.5 h-3.5 text-[#8E8E93] transition-transform"
            :class="stepsExpanded ? 'rotate-180' : ''"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
          >
            <path stroke-linecap="round" stroke-linejoin="round" d="M6 9l6 6 6-6" />
          </svg>
        </button>

        <div v-if="stepsExpanded" class="relative pl-4 border-l border-dashed border-[#D4D4D8] space-y-2">
          <button
            v-if="hiddenStepCount > 0"
            type="button"
            class="text-[12px] text-[#52525B] hover:text-[#171717] bg-white border border-[#E6E6EA] rounded-xl px-3 py-1.5 transition"
            @click="showAllSteps = true"
          >
            显示更早的 {{ hiddenStepCount }} 步
          </button>

          <div
            v-for="ev in visibleToolSteps"
            :key="ev.key"
            class="relative rounded-xl border px-3 py-2 text-[12px] flex items-center justify-between gap-2"
            :class="
              ev.tone === 'error'
                ? 'bg-[#FEF2F2] border-[#FECACA] text-[#B91C1C]'
                : 'bg-[#F3F3F5] border-[#E6E6EA] text-[#3F3F46]'
            "
          >
            <span
              class="absolute -left-[20.5px] top-1/2 -translate-y-1/2 w-2 h-2 rounded-full border border-white"
              :class="ev.tone === 'error' ? 'bg-[#DC2626]' : 'bg-[#D4D4D8]'"
              aria-hidden="true"
            ></span>
            <div class="flex items-center gap-2 min-w-0">
              <svg class="w-3.5 h-3.5 text-[#71717A] shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
                <path stroke-linecap="round" stroke-linejoin="round" d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z" />
                <polyline points="14 2 14 8 20 8" />
              </svg>
              <span class="font-medium truncate">{{ formatStepLabel(ev.label) }}</span>
              <span v-if="ev.detail" class="text-[#71717A] font-mono text-[11px] truncate">{{ ev.detail }}</span>
            </div>
            <span class="text-[11px] text-[#A1A1AA] tabular-nums shrink-0">{{ ev.time }}</span>
          </div>
        </div>
      </div>

      <!-- Collapsible Reasoning Block -->
      <div
        v-if="reasoningText"
        class="ml-8 rounded-xl border border-[#E6E6EA] bg-white px-3.5 py-2.5"
      >
        <details :open="reasoningActive">
          <summary class="text-[12px] text-[#52525B] cursor-pointer select-none font-medium">
            {{ reasoningActive ? "思考中…" : "查看思考过程" }}
          </summary>
          <p class="text-[12px] text-[#52525B] mt-2 whitespace-pre-wrap leading-relaxed max-h-48 overflow-y-auto">
            {{ reasoningText }}
          </p>
        </details>
      </div>

      <!-- Active Thinking Indicator (mirrors blue spinning emblem + "Alex 正在思考") -->
      <div v-if="runActive" class="flex items-center gap-2.5 px-1 text-[13px] text-[#71717A]">
        <span class="w-5 h-5 rounded-full bg-[#2563EB] flex items-center justify-center shrink-0 animate-spin [animation-duration:3s]">
          <svg class="w-3 h-3 text-white" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
            <circle cx="9.2" cy="9.2" r="3.4" />
            <circle cx="15.4" cy="14.8" r="2.5" />
            <circle cx="15.8" cy="8.4" r="1.6" />
          </svg>
        </span>
        <span>{{ activeAgentLabel }} 正在思考</span>
      </div>

      <div
        v-if="lastRunError"
        role="alert"
        class="rounded-2xl bg-[#FEF2F2] border border-[#FECACA] px-3.5 py-2.5 text-[13px] text-[#B91C1C]"
      >
        {{ lastRunError }}
      </div>
    </div>

    <!-- Bottom Floating White Composer Card (matches reference input card) -->
    <div class="px-3 pb-3 pt-1 shrink-0">
      <div
        class="rounded-[20px] bg-white border border-[#E6E6EA] shadow-[0_2px_12px_rgba(0,0,0,0.03)] focus-within:border-[#CFCFD8] transition p-3"
      >
        <textarea
          v-model="input"
          rows="2"
          aria-label="输入消息"
          class="w-full resize-none bg-transparent px-1 pt-0.5 text-[14px] leading-[1.55] text-[#171717] placeholder:text-[#9CA3AF] focus:outline-none min-h-[52px]"
          placeholder="按 Return 发送消息…（@alex / @emma / @bob 指定角色）"
          :disabled="runActive"
          @keydown.enter.exact.prevent="submit"
        ></textarea>

        <!-- Expandable Mode & Model Row -->
        <div
          v-if="showOptions"
          class="mb-2 pt-2 border-t border-[#F1F1F4] flex flex-wrap items-center gap-2"
        >
          <div v-if="!fixedMode" class="inline-flex rounded-lg bg-[#F4F4F5] p-0.5 text-[12px]">
            <button
              type="button"
              class="px-2.5 py-1 rounded-md font-medium transition whitespace-nowrap"
              :class="mode === 'engineer' ? 'bg-white shadow-xs text-[#171717]' : 'text-[#71717A] hover:text-[#171717]'"
              @click="emit('update', { mode: 'engineer' })"
            >
              Engineer
            </button>
            <button
              type="button"
              class="px-2.5 py-1 rounded-md font-medium transition whitespace-nowrap"
              :class="mode === 'team' ? 'bg-white shadow-xs text-[#171717]' : 'text-[#71717A] hover:text-[#171717]'"
              @click="emit('update', { mode: 'team' })"
            >
              Team
            </button>
          </div>

          <select
            :value="model"
            aria-label="选择模型"
            class="text-[12px] text-[#52525B] border border-[#E6E6EA] rounded-lg px-2 py-1 bg-[#FAFAFA] max-w-[150px] focus:outline-none"
            @change="emit('update', { model: ($event.target as HTMLSelectElement).value })"
          >
            <option value="">默认模型</option>
            <option v-for="m in models" :key="m" :value="m">{{ m }}</option>
          </select>
        </div>

        <!-- Bottom Action Bar inside Card -->
        <div class="flex items-center justify-between gap-2 pt-1">
          <div class="flex items-center gap-1.5 min-w-0">
            <button
              type="button"
              :aria-label="showOptions ? '收起模式与模型选项' : '展开模式与模型选项'"
              :aria-expanded="showOptions"
              title="切换模式与模型"
              class="h-8 w-8 rounded-full flex items-center justify-center text-[#52525B] hover:text-[#171717] hover:bg-[#F4F4F5] transition shrink-0"
              :class="showOptions ? 'bg-[#F4F4F5] text-[#171717]' : ''"
              @click="showOptions = !showOptions"
            >
              <svg class="w-[17px] h-[17px]" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9">
                <path stroke-linecap="round" stroke-linejoin="round" d="M12 5v14M5 12h14" />
              </svg>
            </button>

            <button
              type="button"
              class="text-[12px] text-[#71717A] hover:text-[#171717] px-2 py-1 rounded-lg hover:bg-[#F4F4F5] transition whitespace-nowrap"
              @click="showOptions = !showOptions"
            >
              {{ mode === "slides" ? "幻灯片模式" : mode === "team" ? "Team 模式" : "Engineer 模式" }}
            </button>
          </div>

          <div class="flex items-center gap-2 shrink-0">
            <button
              type="button"
              aria-label="配置 API 与 Key"
              :title="hasByok ? `已配置 API（${byok.hostLabel}）` : '配置 API 与 Key'"
              class="h-8 w-8 rounded-full flex items-center justify-center transition shrink-0"
              :class="
                hasByok
                  ? 'text-[#15803D] bg-[#ECFDF5] hover:bg-[#DCFCE7]'
                  : 'text-[#52525B] hover:text-[#171717] hover:bg-[#F4F4F5]'
              "
              @click="byok.openModal()"
            >
              <svg class="w-[16px] h-[16px]" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9">
                <path stroke-linecap="round" stroke-linejoin="round" d="M15 7a4 4 0 11-7.54 1.88L3 13.34V17h3.66l1.34-1.34V14h1.66l1.52-1.52A4 4 0 0115 7z" />
              </svg>
            </button>

            <!-- Send button -->
            <button
              v-if="!runActive"
              type="button"
              aria-label="发送消息"
              class="h-9 w-9 rounded-full flex items-center justify-center transition shrink-0"
              :class="
                input.trim()
                  ? 'bg-[#171717] text-white hover:bg-[#27272A]'
                  : 'bg-[#D4D4D8] text-white cursor-not-allowed'
              "
              :disabled="!input.trim()"
              @click="submit"
            >
              <svg class="w-[17px] h-[17px]" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2">
                <path stroke-linecap="round" stroke-linejoin="round" d="M12 19V5M5 12l7-7 7 7" />
              </svg>
            </button>

            <!-- Stop button (exact black circle with white square from reference) -->
            <button
              v-else
              type="button"
              aria-label="停止运行"
              title="停止当前任务"
              class="h-9 w-9 rounded-full bg-[#171717] text-white hover:bg-[#27272A] flex items-center justify-center transition shrink-0"
              @click="emit('stop')"
            >
              <span class="w-3 h-3 rounded-[3px] bg-white"></span>
            </button>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
