<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";

import { readByok } from "../byok";
import { buildTurnTimelines, describeLiveStatus, type TurnTimeline } from "../chatTimeline";
import type { AgentProfile } from "../data/agents";
import { renderMarkdown } from "../markdown";
import { applyMention, filterMentionAgents, findActiveMention, type ActiveMention } from "../mentions";
import { useAguiStore, type ChatMessage } from "../stores/agui";
import { useByokStore } from "../stores/byok";
import type { Mode } from "../types";
import AgentBadge from "./AgentBadge.vue";
import MentionPicker from "./MentionPicker.vue";
import MessageBubble from "./MessageBubble.vue";
import ToolGroupCard from "./ToolGroupCard.vue";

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
const textareaEl = ref<HTMLTextAreaElement | null>(null);
const listEl = ref<HTMLElement | null>(null);
const showOptions = ref(false);
const bannerDismissed = ref(false);
const pinnedToBottom = ref(true);
const activeMention = ref<ActiveMention | null>(null);
const mentionIndex = ref(0);
/** 按轮次记录"已处理 N 步"是否折叠；默认展开以匹配 Atoms 时间线视图 */
const turnCollapsed = ref<Record<number, boolean>>({});

const mentionEnabled = computed(() => props.mode === "team" && !props.runActive);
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
  const caret = el?.selectionStart ?? input.value.length;
  const found = findActiveMention(input.value, caret);
  const queryChanged = found?.query !== activeMention.value?.query;
  activeMention.value = found;
  if (queryChanged || !found) {
    mentionIndex.value = 0;
  }
}

function onComposerKeyup(e: KeyboardEvent) {
  if (["ArrowDown", "ArrowUp", "Enter", "Tab", "Escape"].includes(e.key)) return;
  syncMention();
}

function selectMention(agent: AgentProfile) {
  if (!activeMention.value) return;
  const res = applyMention(input.value, activeMention.value, agent.id);
  input.value = res.text;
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

function triggerMentionButton() {
  if (!mentionEnabled.value) return;
  const el = textareaEl.value;
  const caret = el?.selectionStart ?? input.value.length;
  const before = input.value.slice(0, caret);
  const after = input.value.slice(caret);
  const needsSpace = before.length > 0 && !/[\s,，。；;、：:（(【\[]$/.test(before);
  const insert = needsSpace ? " @" : "@";
  input.value = before + insert + after;
  const nextCaret = before.length + insert.length;
  nextTick(() => {
    if (el) {
      el.focus();
      el.setSelectionRange(nextCaret, nextCaret);
    }
    syncMention();
  });
}

function onComposerKeydown(e: KeyboardEvent) {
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

function currentByok(): any | undefined {
  return readByok();
}

const defaultAgent = computed(() => (props.mode === "team" ? "mike" : "alex"));

const turns = computed<TurnTimeline[]>(() =>
  buildTurnTimelines({
    userEntries: props.userEntries,
    messages: props.messages,
    terminalEvents: agui.terminalEvents,
    activity: agui.activity,
    reasonings: agui.reasonings,
    runActive: props.runActive,
    defaultAgent: defaultAgent.value,
  }),
);

const activeTurn = computed(() => turns.value.find((t) => t.turn === agui.turnCount) ?? turns.value.at(-1));

const activeTurnSteps = computed(() => activeTurn.value?.stepCount ?? 0);

const activeAgentLabel = computed(() => {
  const agent = activeTurn.value?.agent || defaultAgent.value;
  return agent.charAt(0).toUpperCase() + agent.slice(1);
});

const liveStatusText = computed(() =>
  describeLiveStatus({
    agentLabel: activeAgentLabel.value,
    turnCount: agui.turnCount,
    terminalEvents: agui.terminalEvents,
    messages: props.messages,
    reasoningActive: props.reasoningActive,
  }),
);

function isStepsExpanded(turnNumber: number): boolean {
  return !turnCollapsed.value[turnNumber];
}

function toggleTurnSteps(turnNumber: number) {
  turnCollapsed.value = {
    ...turnCollapsed.value,
    [turnNumber]: !turnCollapsed.value[turnNumber],
  };
}

function isActiveTurn(turnNumber: number): boolean {
  return props.runActive && turnNumber === agui.turnCount;
}

function onScroll() {
  const el = listEl.value;
  if (!el) return;
  pinnedToBottom.value = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
}

function scrollToBottom(smooth = false) {
  const el = listEl.value;
  if (!el) return;
  el.scrollTo({ top: el.scrollHeight, behavior: smooth ? "smooth" : "auto" });
  pinnedToBottom.value = true;
}

function submit() {
  const text = input.value.trim();
  if (!text || props.runActive) return;
  input.value = "";
  activeMention.value = null;
  bannerDismissed.value = false;
  pinnedToBottom.value = true;
  emit("send", {
    message: text,
    mode: props.mode,
    model: props.model || null,
    byok: currentByok(),
  });
}

watch(
  () => props.mode,
  () => {
    activeMention.value = null;
  },
);

watch(
  () => props.pid,
  () => {
    turnCollapsed.value = {};
    bannerDismissed.value = false;
    pinnedToBottom.value = true;
  },
);

watch(
  () => [
    props.messages.length,
    props.messages.at(-1)?.text,
    props.userEntries.length,
    props.reasoningText,
    agui.activity.length,
    agui.terminalEvents.length,
  ],
  () => {
    if (!pinnedToBottom.value) return;
    requestAnimationFrame(() => {
      scrollToBottom(false);
    });
  },
);
</script>

<template>
  <div class="h-full flex flex-col bg-[#F7F7F8]">
    <!-- Floating Progress Bar when building -->
    <div v-if="runActive && !bannerDismissed" class="px-3.5 pt-2 shrink-0">
      <div
        class="rounded-2xl bg-white/95 border border-[#E6E6EA] shadow-[0_2px_10px_rgba(0,0,0,0.03)] px-3.5 py-2 flex items-center justify-between gap-3"
      >
        <div class="flex items-center gap-2 min-w-0">
          <span class="text-[13px] font-medium text-[#171717] shrink-0">
            {{ mode === "slides" ? "制作幻灯片" : "持续构建" }}
          </span>
          <span class="text-[12px] text-[#71717A] truncate">
            {{ liveStatusText }}
          </span>
        </div>
        <div class="flex items-center gap-2.5 shrink-0">
          <div class="w-10 h-2 rounded-full bg-[#E4E4E7] overflow-hidden">
            <div class="h-full w-2/3 rounded-full bg-[#3B82F6] animate-pulse"></div>
          </div>
          <span v-if="activeTurnSteps > 0" class="text-[12px] text-[#52525B] tabular-nums">
            {{ activeTurnSteps }} 步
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

    <!-- Interleaved Per-Turn Messages & Process Timeline -->
    <div class="relative flex-1 min-h-0">
      <div
        ref="listEl"
        class="h-full overflow-y-auto px-4 py-4 space-y-6"
        @scroll="onScroll"
      >
        <div
          v-if="turns.length === 0 && !runActive && !lastRunError"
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

        <div v-for="turn in turns" :key="turn.turn" class="space-y-4">
          <!-- User Message -->
          <MessageBubble v-if="turn.user" role="user" :text="turn.user.text" />

          <!-- Assistant Turn: Single Header + Collapsible Interleaved Timeline + Markdown Final Reply -->
          <div v-if="turn.hasAssistantContent" class="space-y-3">
            <AgentBadge :agent="turn.agent" :time="turn.startedTime || undefined" />

            <!-- Process Nodes (interleaved reasoning, narration, grouped tool cards) -->
            <div v-if="turn.processNodes.length > 0" class="pl-8 space-y-2.5">
              <template v-if="turn.stepCount > 0">
                <button
                  type="button"
                  class="inline-flex items-center gap-1.5 text-[12.5px] font-medium text-[#52525B] hover:text-[#171717] transition"
                  :aria-expanded="isStepsExpanded(turn.turn)"
                  @click="toggleTurnSteps(turn.turn)"
                >
                  <span
                    v-if="isActiveTurn(turn.turn)"
                    class="w-3.5 h-3.5 rounded-full border-[1.75px] border-[#3B82F6]/30 border-t-[#2563EB] animate-spin shrink-0"
                    aria-hidden="true"
                  ></span>
                  <svg
                    v-else
                    class="w-3.5 h-3.5 text-[#52525B] shrink-0"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="2"
                    aria-hidden="true"
                  >
                    <circle cx="12" cy="12" r="9" />
                    <path stroke-linecap="round" stroke-linejoin="round" d="M8.5 12.5l2.2 2.2 4.8-5" />
                  </svg>
                  <span class="tabular-nums">已处理 {{ turn.stepCount }} 步</span>
                  <svg
                    class="w-3.5 h-3.5 text-[#8E8E93] transition-transform"
                    :class="isStepsExpanded(turn.turn) ? 'rotate-180' : ''"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="2"
                    aria-hidden="true"
                  >
                    <path stroke-linecap="round" stroke-linejoin="round" d="M6 9l6 6 6-6" />
                  </svg>
                </button>

                <div
                  v-if="isStepsExpanded(turn.turn)"
                  class="relative ml-[6px] pl-4 border-l border-dashed border-[#D4D4D8] space-y-3"
                >
                  <div v-for="node in turn.processNodes" :key="node.key" class="relative">
                    <!-- Reasoning Node -->
                    <template v-if="node.kind === 'reasoning'">
                      <span
                        class="absolute -left-[20.5px] top-3 w-2 h-2 rounded-full bg-[#D4D4D8] ring-2 ring-[#F7F7F8]"
                        aria-hidden="true"
                      ></span>
                      <details
                        :open="!node.block.done && runActive"
                        class="group rounded-xl border border-[#E6E6EA] bg-white px-3 py-2"
                      >
                        <summary
                          class="list-none [&::-webkit-details-marker]:hidden text-[12px] text-[#52525B] cursor-pointer select-none font-medium flex items-center justify-between gap-2"
                        >
                          <span class="inline-flex items-center gap-1.5">
                            <svg
                              class="w-3.5 h-3.5 text-[#8E8E93] transition-transform group-open:rotate-90 shrink-0"
                              viewBox="0 0 24 24"
                              fill="none"
                              stroke="currentColor"
                              stroke-width="2"
                              aria-hidden="true"
                            >
                              <path stroke-linecap="round" stroke-linejoin="round" d="M9 6l6 6-6 6" />
                            </svg>
                            <span>{{ !node.block.done && runActive ? "思考中…" : "查看思考过程" }}</span>
                          </span>
                          <span v-if="node.durationSec" class="text-[11px] text-[#A1A1AA] tabular-nums">
                            {{ node.durationSec }}
                          </span>
                        </summary>
                        <div
                          class="mt-2 text-[12px] text-[#52525B] whitespace-pre-wrap break-words overflow-x-hidden leading-relaxed max-h-48 overflow-y-auto"
                        >
                          {{ node.block.text }}
                        </div>
                      </details>
                    </template>

                    <!-- Narration Node (interleaved explanation before tool call) -->
                    <template v-else-if="node.kind === 'narration'">
                      <span
                        class="absolute -left-[20.5px] top-[9px] w-2 h-2 rounded-full bg-[#D4D4D8] ring-2 ring-[#F7F7F8]"
                        aria-hidden="true"
                      ></span>
                      <div class="atoms-md atoms-md-inline min-w-0">
                        <div v-html="renderMarkdown(node.message.text)"></div>
                        <span
                          v-if="node.streaming"
                          class="inline-block w-1.5 h-3.5 align-text-bottom bg-[#2563EB] animate-pulse ml-0.5 rounded-xs"
                        ></span>
                      </div>
                    </template>

                    <!-- Tool Group Card -->
                    <template v-else>
                      <span
                        class="absolute -left-[20.5px] top-3.5 w-2 h-2 rounded-full ring-2 ring-[#F7F7F8]"
                        :class="
                          node.steps.some((s) => s.isError)
                            ? 'bg-[#DC2626]'
                            : node.steps.some((s) => s.status === 'running')
                              ? 'bg-[#2563EB] animate-pulse'
                              : 'bg-[#D4D4D8]'
                        "
                        aria-hidden="true"
                      ></span>
                      <ToolGroupCard :steps="node.steps" />
                    </template>
                  </div>
                </div>
              </template>

              <!-- Reasoning-only before any tool call (no fake "已处理 0 步" toggle) -->
              <template v-else>
                <div v-for="node in turn.processNodes" :key="node.key">
                  <details
                    v-if="node.kind === 'reasoning'"
                    :open="!node.block.done && runActive"
                    class="group rounded-xl border border-[#E6E6EA] bg-white px-3.5 py-2.5"
                  >
                    <summary
                      class="list-none [&::-webkit-details-marker]:hidden text-[12px] text-[#52525B] cursor-pointer select-none font-medium flex items-center justify-between gap-2"
                    >
                      <span class="inline-flex items-center gap-1.5">
                        <svg
                          class="w-3.5 h-3.5 text-[#8E8E93] transition-transform group-open:rotate-90 shrink-0"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          stroke-width="2"
                          aria-hidden="true"
                        >
                          <path stroke-linecap="round" stroke-linejoin="round" d="M9 6l6 6-6 6" />
                        </svg>
                        <span>{{ !node.block.done && runActive ? "思考中…" : "查看思考过程" }}</span>
                      </span>
                      <span v-if="node.durationSec" class="text-[11px] text-[#A1A1AA] tabular-nums">
                        {{ node.durationSec }}
                      </span>
                    </summary>
                    <div
                      class="mt-2 text-[12px] text-[#52525B] whitespace-pre-wrap break-words overflow-x-hidden leading-relaxed max-h-48 overflow-y-auto"
                    >
                      {{ node.block.text }}
                    </div>
                  </details>
                </div>
              </template>
            </div>

            <!-- Final Summary Markdown Messages (below process timeline) -->
            <div v-if="turn.finalMessages.length > 0" class="pl-8 space-y-3">
              <MessageBubble
                v-for="msg in turn.finalMessages"
                :key="msg.id"
                role="assistant"
                :agent="msg.agent || turn.agent"
                :text="msg.text"
                :streaming="!msg.done && runActive"
                :hide-header="true"
              />
            </div>
          </div>
        </div>

        <!-- Active Live Status Indicator -->
        <div v-if="runActive" class="flex items-center gap-2.5 px-1 text-[13px] text-[#71717A]">
          <span class="w-5 h-5 rounded-full bg-[#2563EB] flex items-center justify-center shrink-0 animate-spin [animation-duration:3s]">
            <svg class="w-3 h-3 text-white" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <circle cx="9.2" cy="9.2" r="3.4" />
              <circle cx="15.4" cy="14.8" r="2.5" />
              <circle cx="15.8" cy="8.4" r="1.6" />
            </svg>
          </span>
          <span class="truncate">{{ liveStatusText }}</span>
        </div>

        <div
          v-if="lastRunError"
          role="alert"
          class="rounded-2xl bg-[#FEF2F2] border border-[#FECACA] px-3.5 py-2.5 text-[13px] text-[#B91C1C]"
        >
          {{ lastRunError }}
        </div>
      </div>

      <!-- Floating Scroll-to-Bottom Button (appears when user scrolls up) -->
      <button
        v-if="!pinnedToBottom"
        type="button"
        aria-label="滚动到底部"
        title="滚动到底部"
        class="absolute bottom-3 left-1/2 -translate-x-1/2 h-8 w-8 rounded-full bg-white border border-[#E6E6EA] shadow-[0_2px_10px_rgba(0,0,0,0.08)] flex items-center justify-center text-[#52525B] hover:text-[#171717] hover:bg-[#FAFAFA] transition"
        @click="scrollToBottom(true)"
      >
        <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
          <path stroke-linecap="round" stroke-linejoin="round" d="M12 5v14M5 12l7 7 7-7" />
        </svg>
      </button>
    </div>

    <!-- Bottom Floating White Composer Card -->
    <div class="relative px-3 pb-3 pt-1 shrink-0">
      <!-- Floating @Mention Picker above Composer (Team mode) -->
      <div v-if="mentionOpen" class="absolute left-3 right-3 bottom-full mb-1.5 z-30">
        <MentionPicker
          :agents="mentionCandidates"
          :active-index="mentionIndex"
          @hover="mentionIndex = $event"
          @select="selectMention"
        />
      </div>

      <div
        class="rounded-[20px] bg-white border border-[#E6E6EA] shadow-[0_2px_12px_rgba(0,0,0,0.03)] focus-within:border-[#CFCFD8] transition p-3"
      >
        <textarea
          ref="textareaEl"
          v-model="input"
          rows="2"
          aria-label="输入消息"
          class="w-full resize-none bg-transparent px-1 pt-0.5 text-[14px] leading-[1.55] text-[#171717] placeholder:text-[#9CA3AF] focus:outline-none min-h-[52px]"
          :placeholder="
            mode === 'team'
              ? '按 Return 发送消息…（输入 @ 指定团队成员）'
              : '按 Return 发送消息…'
          "
          :disabled="runActive"
          @input="syncMention"
          @click="syncMention"
          @keyup="onComposerKeyup"
          @blur="activeMention = null"
          @keydown="onComposerKeydown"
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

            <button
              v-if="mentionEnabled"
              type="button"
              aria-label="提及团队成员"
              title="输入 @ 选择团队成员"
              class="h-7 px-2 rounded-lg text-[12px] font-medium text-[#52525B] hover:text-[#171717] hover:bg-[#F4F4F5] transition whitespace-nowrap"
              @mousedown.prevent="triggerMentionButton"
            >
              @ 成员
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

            <!-- Stop button -->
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
