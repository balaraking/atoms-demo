<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";

import { readByok, type ByokConfig } from "../byok";
import {
  buildTurnTimelines,
  describeLiveStatus,
  pickInitialTurnCount,
  type AgentSegment,
  type TurnTimeline,
} from "../chatTimeline";
import { getAgentProfile, type AgentProfile } from "../data/agents";
import { renderMarkdown } from "../markdown";
import { applyMention, filterMentionAgents, findActiveMention, type ActiveMention } from "../mentions";
import { useAguiStore, type ChatMessage } from "../stores/agui";
import type { ChatUpdatePayload, Mode } from "../types";
import AgentBadge from "./AgentBadge.vue";
import MentionPicker from "./MentionPicker.vue";
import MessageBubble from "./MessageBubble.vue";
import ReasoningNode from "./ReasoningNode.vue";
import ShimmerImage from "./ShimmerImage.vue";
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
  /** 项目历史记录加载中：显示骨架屏并禁止发送 */
  loading?: boolean;
  /** 正在取消当前运行：暂停按钮展示 loading 态 */
  stopping?: boolean;
}>();

const emit = defineEmits<{
  send: [payload: { message: string; mode: Mode; model: string | null; byok?: ByokConfig }];
  stop: [];
  update: [payload: ChatUpdatePayload];
}>();

const agui = useAguiStore();

const input = ref("");
const textareaEl = ref<HTMLTextAreaElement | null>(null);
const listEl = ref<HTMLElement | null>(null);
const showOptions = ref(false);
const bannerDismissed = ref(false);
const pinnedToBottom = ref(true);
const activeMention = ref<ActiveMention | null>(null);
const mentionIndex = ref(0);
/** 按智能体发言段记录"已处理 N 步"是否折叠 */
const segmentCollapsed = ref<Record<string, boolean>>({});

const composerBlocked = computed(
  () => props.runActive || Boolean(props.loading) || Boolean(props.stopping),
);

const mentionEnabled = computed(
  () => !props.fixedMode && (props.mode === "team" || props.mode === "engineer") && !composerBlocked.value,
);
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

function currentByok(): ByokConfig | undefined {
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
    activeTurn: agui.turnCount,
    turnModes: agui.turnModes,
    turnEscalations: agui.turnEscalations,
  }),
);

const activeTurn = computed(() => turns.value.find((t) => t.turn === agui.turnCount) ?? turns.value.at(-1));

const activeTurnSteps = computed(() => activeTurn.value?.stepCount ?? 0);

const activeTurnLeadAgent = computed(() => {
  const m = activeTurn.value?.mode;
  if (m === "team") return "mike";
  if (m === "engineer" || m === "slides") return "alex";
  return defaultAgent.value;
});

const activeAgentLabel = computed(() => {
  const segs = activeTurn.value?.segments ?? [];
  const activeSeg = [...segs].reverse().find((s) => s.active);
  const agent =
    activeSeg?.agent || segs.at(-1)?.agent || activeTurn.value?.agent || activeTurnLeadAgent.value;
  return getAgentProfile(agent).name;
});

const liveStatusText = computed(() =>
  describeLiveStatus({
    agentLabel: activeAgentLabel.value,
    leadAgent: activeTurnLeadAgent.value,
    turnCount: agui.turnCount,
    terminalEvents: agui.terminalEvents,
    messages: props.messages,
    reasoningActive: props.reasoningActive,
    segments: activeTurn.value?.segments,
  }),
);

const displayLiveStatus = computed(() =>
  props.stopping ? "正在暂停当前任务…" : liveStatusText.value,
);

/** 向前补充历史时每次展开的轮数 */
const MORE_TURNS = 5;
/** 距顶部小于这个距离时，自动向前补上更早的轮次 */
const LOAD_EARLIER_THRESHOLD_PX = 240;
/** 当前渲染的轮数（从最新一轮算起）：首屏只带最近的轮次，更早的在往上滑时自动补上 */
const visibleTurnCount = ref(0);
let loadingEarlier = false;

const visibleTurns = computed(() => {
  const all = turns.value;
  return all.slice(Math.max(0, all.length - visibleTurnCount.value));
});
const hiddenTurnCount = computed(() =>
  Math.max(0, turns.value.length - visibleTurns.value.length),
);

watch(
  turns,
  (next) => {
    // 窗口只增不减：新增轮次、重新加载历史都不会把正在看的内容挤出窗口
    visibleTurnCount.value = Math.max(visibleTurnCount.value, pickInitialTurnCount(next));
  },
  { immediate: true },
);

/** 向前补上更早的轮次：新内容出现在上方，正在看的位置保持不动 */
async function loadEarlierTurns() {
  const el = listEl.value;
  if (!el || loadingEarlier || hiddenTurnCount.value === 0) return;
  loadingEarlier = true;
  try {
    const wasScrollable = el.scrollHeight > el.clientHeight;
    const prevTop = el.scrollTop;
    const prevHeight = el.scrollHeight;
    visibleTurnCount.value += MORE_TURNS;
    await nextTick();
    if (listEl.value !== el) return;
    if (wasScrollable) {
      el.scrollTop = prevTop + (el.scrollHeight - prevHeight);
    } else {
      // 原本不足一屏、停在底部：补充之后仍然停在底部
      scrollToBottom(false);
    }
  } finally {
    loadingEarlier = false;
  }
}

watch(
  () => [visibleTurns.value.length, hiddenTurnCount.value],
  () => {
    // 内容不足一屏时无从“往上滑”：直接向前补充，直到可以滚动或历史已全部展示
    const el = listEl.value;
    if (el && el.scrollHeight <= el.clientHeight) {
      void loadEarlierTurns();
    }
  },
  { flush: "post" },
);

function isSegmentStepsExpanded(seg: AgentSegment): boolean {
  const explicit = segmentCollapsed.value[seg.key];
  if (explicit !== undefined) return !explicit;
  // 纯任务指派步骤已由下方 指派中 / OK | 角色 徽章直观展示，默认收起避免重复转圈
  if (seg.handoffOnlySteps) return false;
  return true;
}

function toggleSegmentSteps(seg: AgentSegment) {
  const nextCollapsed = isSegmentStepsExpanded(seg);
  segmentCollapsed.value = {
    ...segmentCollapsed.value,
    [seg.key]: nextCollapsed,
  };
}

function isSegmentActive(turnNumber: number, seg: AgentSegment): boolean {
  return props.runActive && turnNumber === agui.turnCount && seg.active;
}

function onScroll() {
  const el = listEl.value;
  if (!el) return;
  pinnedToBottom.value = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
  // 往上滑到接近顶部时自动补上更早的轮次（没有“加载更多”按钮）
  if (el.scrollTop <= LOAD_EARLIER_THRESHOLD_PX) {
    void loadEarlierTurns();
  }
}

function scrollToBottom(smooth = false) {
  const el = listEl.value;
  if (!el) return;
  el.scrollTo({ top: el.scrollHeight, behavior: smooth ? "smooth" : "auto" });
  pinnedToBottom.value = true;
}

function submit() {
  const text = input.value.trim();
  if (!text || composerBlocked.value) return;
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
    segmentCollapsed.value = {};
    bannerDismissed.value = false;
    pinnedToBottom.value = true;
    visibleTurnCount.value = 0;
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
            {{ displayLiveStatus }}
          </span>
        </div>
        <div class="flex items-center gap-2.5 shrink-0">
          <div class="w-10 h-2 rounded-full bg-[#E4E4E7] overflow-hidden">
            <div class="h-full rounded-full bg-[#3B82F6] atoms-indeterminate"></div>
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
          v-if="loading && turns.length === 0 && !runActive && !lastRunError"
          role="status"
          aria-live="polite"
          aria-label="正在加载对话记录"
          class="space-y-5 pt-2"
        >
          <div class="flex items-center gap-2 text-[12.5px] text-[#71717A] px-1">
            <span
              class="w-3.5 h-3.5 rounded-full border-[1.75px] border-[#D4D4D8] border-t-[#171717] animate-spin shrink-0"
              aria-hidden="true"
            ></span>
            <span>正在加载对话记录…</span>
          </div>

          <!-- User message skeleton -->
          <div class="flex justify-end">
            <div class="w-[74%] rounded-[18px] bg-white border border-[#ECECEF] p-3.5 space-y-2">
              <div class="h-3 w-[88%] rounded-md atoms-shimmer"></div>
              <div class="h-3 w-[56%] rounded-md atoms-shimmer"></div>
            </div>
          </div>

          <!-- Assistant turn skeleton -->
          <div class="space-y-3">
            <div class="flex items-center gap-2">
              <div class="w-6 h-6 rounded-full atoms-shimmer shrink-0"></div>
              <div class="h-3 w-16 rounded-md atoms-shimmer"></div>
              <div class="h-2.5 w-10 rounded-md atoms-shimmer"></div>
            </div>
            <div class="pl-8 space-y-2.5">
              <div class="h-10 w-[86%] rounded-xl border border-[#ECECEF] bg-white p-2.5 flex items-center gap-2.5">
                <div class="w-4 h-4 rounded-md atoms-shimmer shrink-0"></div>
                <div class="h-2.5 w-2/3 rounded-md atoms-shimmer"></div>
              </div>
              <div class="space-y-2 pt-1">
                <div class="h-3 w-[94%] rounded-md atoms-shimmer"></div>
                <div class="h-3 w-[82%] rounded-md atoms-shimmer"></div>
                <div class="h-3 w-[61%] rounded-md atoms-shimmer"></div>
              </div>
            </div>
          </div>
        </div>

        <div
          v-else-if="turns.length === 0 && !runActive && !lastRunError"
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

        <div v-for="turn in visibleTurns" :key="turn.turn" class="space-y-4">
          <!-- User Message -->
          <MessageBubble v-if="turn.user" role="user" :text="turn.user.text" />

          <!-- Auto-Escalation Notice (Engineer -> Team) -->
          <div v-if="turn.escalation" class="flex items-center">
            <div
              class="inline-flex items-center gap-1.5 rounded-full bg-[#EFF6FF] border border-[#DBEAFE] px-3 py-1 text-[12px] font-medium text-[#1D4ED8]"
            >
              <svg
                class="w-3.5 h-3.5 shrink-0"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                aria-hidden="true"
              >
                <path stroke-linecap="round" stroke-linejoin="round" d="M17 21v-2a4 4 0 00-4-4H5a4 4 0 00-4 4v2" />
                <circle cx="9" cy="7" r="4" />
                <path stroke-linecap="round" stroke-linejoin="round" d="M23 21v-2a4 4 0 00-3-3.87M16 3.13a4 4 0 010 7.75" />
              </svg>
              <span>{{ turn.escalation.reason }}</span>
            </div>
          </div>

          <!-- Assistant Turn: Sequential Per-Agent Dialogue Segments -->
          <div v-if="turn.hasAssistantContent" class="space-y-5">
            <div v-for="seg in turn.segments" :key="seg.key" class="space-y-2.5">
              <AgentBadge :agent="seg.agent" :time="seg.startedTime || undefined" />

              <!-- Process Nodes (interleaved reasoning, narration, grouped tool cards) -->
              <div v-if="seg.processNodes.length > 0" class="pl-9 space-y-2.5">
                <template v-if="seg.stepCount > 0">
                  <button
                    type="button"
                    class="inline-flex items-center gap-1.5 text-[12.5px] font-medium text-[#52525B] hover:text-[#171717] transition cursor-pointer"
                    :aria-expanded="isSegmentStepsExpanded(seg)"
                    @click="toggleSegmentSteps(seg)"
                  >
                    <span
                      v-if="isSegmentActive(turn.turn, seg)"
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
                    <span
                      v-if="isSegmentActive(turn.turn, seg)"
                      class="tabular-nums text-[#2563EB]"
                    >
                      处理中 · {{ seg.stepCount }} 步
                    </span>
                    <span v-else class="tabular-nums">已处理 {{ seg.stepCount }} 步</span>
                    <svg
                      class="w-3.5 h-3.5 text-[#8E8E93] transition-transform"
                      :class="isSegmentStepsExpanded(seg) ? 'rotate-180' : ''"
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
                    v-if="isSegmentStepsExpanded(seg)"
                    class="relative ml-[6px] pl-4 border-l border-dashed border-[#D4D4D8] space-y-3"
                  >
                    <div v-for="node in seg.processNodes" :key="node.key" class="relative">
                      <!-- Reasoning Node -->
                      <template v-if="node.kind === 'reasoning'">
                        <span
                          class="absolute -left-[20.5px] top-[6px] w-2 h-2 rounded-full ring-2 ring-[#F7F7F8]"
                          :class="!node.block.done && runActive ? 'bg-[#3B82F6] animate-pulse' : 'bg-[#D4D4D8]'"
                          aria-hidden="true"
                        ></span>
                        <ReasoningNode
                          :block="node.block"
                          :duration-sec="node.durationSec"
                          :active="!node.block.done && runActive"
                        />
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

                    <!-- Live Inter-Step Waiting / Thinking Node inside active timeline rail -->
                    <div
                      v-if="isSegmentActive(turn.turn, seg) && seg.waitingHint && seg.messages.length === 0"
                      role="status"
                      aria-live="polite"
                      data-testid="segment-live-waiting"
                      class="relative"
                    >
                      <span
                        class="absolute -left-[20.5px] top-[11px] flex h-2 w-2 items-center justify-center"
                        aria-hidden="true"
                      >
                        <span
                          class="absolute inline-flex h-full w-full rounded-full bg-[#60A5FA] opacity-75 animate-ping"
                        ></span>
                        <span
                          class="relative inline-flex h-2 w-2 rounded-full bg-[#2563EB] ring-2 ring-[#F7F7F8]"
                        ></span>
                      </span>
                      <div
                        class="inline-flex max-w-full items-center gap-2 rounded-xl bg-[#EFF6FF]/80 border border-[#DBEAFE] px-3 py-1.5 text-[12px] text-[#1D4ED8]"
                      >
                        <span
                          class="w-3 h-3 rounded-full border-[1.75px] border-[#93C5FD] border-t-[#2563EB] animate-spin shrink-0"
                          aria-hidden="true"
                        ></span>
                        <span class="font-medium truncate">{{ seg.waitingHint }}</span>
                        <span class="atoms-pulse-dots inline-flex items-center gap-0.5 shrink-0" aria-hidden="true">
                          <span></span>
                          <span></span>
                          <span></span>
                        </span>
                      </div>
                    </div>
                  </div>
                </template>

                <!-- Reasoning-only before any tool call: same borderless Atoms timeline rail (no white box) -->
                <template v-else>
                  <div class="relative ml-[6px] pl-4 border-l border-dashed border-[#D4D4D8] space-y-2.5">
                    <div v-for="node in seg.processNodes" :key="node.key" class="relative">
                      <template v-if="node.kind === 'reasoning'">
                        <span
                          class="absolute -left-[20.5px] top-[6px] w-2 h-2 rounded-full ring-2 ring-[#F7F7F8]"
                          :class="!node.block.done && runActive ? 'bg-[#3B82F6] animate-pulse' : 'bg-[#D4D4D8]'"
                          aria-hidden="true"
                        ></span>
                        <ReasoningNode
                          :block="node.block"
                          :duration-sec="node.durationSec"
                          :active="!node.block.done && runActive"
                        />
                      </template>
                    </div>

                    <div
                      v-if="isSegmentActive(turn.turn, seg) && seg.waitingHint && seg.messages.length === 0"
                      role="status"
                      aria-live="polite"
                      data-testid="segment-live-waiting"
                      class="relative"
                    >
                      <span
                        class="absolute -left-[20.5px] top-[11px] flex h-2 w-2 items-center justify-center"
                        aria-hidden="true"
                      >
                        <span
                          class="absolute inline-flex h-full w-full rounded-full bg-[#60A5FA] opacity-75 animate-ping"
                        ></span>
                        <span
                          class="relative inline-flex h-2 w-2 rounded-full bg-[#2563EB] ring-2 ring-[#F7F7F8]"
                        ></span>
                      </span>
                      <div
                        class="inline-flex max-w-full items-center gap-2 rounded-xl bg-[#EFF6FF]/80 border border-[#DBEAFE] px-3 py-1.5 text-[12px] text-[#1D4ED8]"
                      >
                        <span
                          class="w-3 h-3 rounded-full border-[1.75px] border-[#93C5FD] border-t-[#2563EB] animate-spin shrink-0"
                          aria-hidden="true"
                        ></span>
                        <span class="font-medium truncate">{{ seg.waitingHint }}</span>
                        <span class="atoms-pulse-dots inline-flex items-center gap-0.5 shrink-0" aria-hidden="true">
                          <span></span>
                          <span></span>
                          <span></span>
                        </span>
                      </div>
                    </div>
                  </div>
                </template>
              </div>

              <!-- Segment Prose Messages (Markdown with @Role pills + snug OK handoff badges) -->
              <div v-if="seg.messages.length > 0" class="pl-9 space-y-3">
                <MessageBubble
                  v-for="(msg, msgIdx) in seg.messages"
                  :key="msg.id"
                  role="assistant"
                  :agent="msg.agent || seg.agent"
                  :text="msg.text"
                  :streaming="!msg.done && runActive"
                  :hide-header="true"
                >
                  <template v-if="msgIdx === seg.messages.length - 1 && seg.handoffs.length > 0" #after>
                    <div class="mt-2 flex flex-wrap items-center gap-2">
                      <div
                        v-for="handoff in seg.handoffs"
                        :key="handoff.key"
                        :title="handoff.task || `已将任务指派给 ${getAgentProfile(handoff.toAgent).name}`"
                        class="inline-flex items-center gap-2 rounded-full bg-[#EFEFF1] border border-[#E4E4E7]/90 px-2.5 py-1 text-[12px] leading-none select-none"
                      >
                        <span
                          v-if="handoff.status === 'running'"
                          class="inline-flex items-center gap-1 text-[#2563EB] font-semibold"
                        >
                          <span
                            class="w-2.5 h-2.5 rounded-full border-[1.5px] border-[#93C5FD] border-t-[#2563EB] animate-spin"
                            aria-hidden="true"
                          ></span>
                          <span>指派中</span>
                        </span>
                        <span
                          v-else-if="handoff.status === 'error'"
                          class="font-bold text-[#DC2626]"
                        >
                          异常
                        </span>
                        <span
                          v-else
                          class="font-extrabold italic tracking-tight text-[#C26D1F]"
                        >
                          OK
                        </span>
                        <span class="h-3 w-px bg-[#D4D4D8]" aria-hidden="true"></span>
                        <span class="inline-flex items-center gap-1.5 text-[#3F3F46] font-medium">
                          <span
                            class="w-4 h-4 rounded-full overflow-hidden shrink-0"
                            :class="getAgentProfile(handoff.toAgent).avatarBg"
                          >
                            <ShimmerImage
                              :src="getAgentProfile(handoff.toAgent).avatar"
                              :alt="getAgentProfile(handoff.toAgent).name"
                              img-class="w-full h-full object-cover"
                            />
                          </span>
                          <span>{{ getAgentProfile(handoff.toAgent).name }}</span>
                        </span>
                      </div>
                    </div>
                  </template>
                </MessageBubble>
              </div>

              <!-- Fallback Handoff Pills when a delegation happened without preceding text -->
              <div
                v-else-if="seg.handoffs.length > 0"
                class="pl-9 flex flex-wrap items-center gap-2 pt-0.5"
              >
                <div
                  v-for="handoff in seg.handoffs"
                  :key="handoff.key"
                  :title="handoff.task || `已将任务指派给 ${getAgentProfile(handoff.toAgent).name}`"
                  class="inline-flex items-center gap-2 rounded-full bg-[#EFEFF1] border border-[#E4E4E7]/90 px-2.5 py-1 text-[12px] leading-none select-none"
                >
                  <span
                    v-if="handoff.status === 'running'"
                    class="inline-flex items-center gap-1 text-[#2563EB] font-semibold"
                  >
                    <span
                      class="w-2.5 h-2.5 rounded-full border-[1.5px] border-[#93C5FD] border-t-[#2563EB] animate-spin"
                      aria-hidden="true"
                    ></span>
                    <span>指派中</span>
                  </span>
                  <span
                    v-else-if="handoff.status === 'error'"
                    class="font-bold text-[#DC2626]"
                  >
                    异常
                  </span>
                  <span
                    v-else
                    class="font-extrabold italic tracking-tight text-[#C26D1F]"
                  >
                    OK
                  </span>
                  <span class="h-3 w-px bg-[#D4D4D8]" aria-hidden="true"></span>
                  <span class="inline-flex items-center gap-1.5 text-[#3F3F46] font-medium">
                    <span
                      class="w-4 h-4 rounded-full overflow-hidden shrink-0"
                      :class="getAgentProfile(handoff.toAgent).avatarBg"
                    >
                      <ShimmerImage
                        :src="getAgentProfile(handoff.toAgent).avatar"
                        :alt="getAgentProfile(handoff.toAgent).name"
                        img-class="w-full h-full object-cover"
                      />
                    </span>
                    <span>{{ getAgentProfile(handoff.toAgent).name }}</span>
                  </span>
                </div>
              </div>

              <!-- Live Inter-Step Waiting Pill below segment prose when the latest node was text (or before first tool) -->
              <div
                v-if="
                  isSegmentActive(turn.turn, seg) &&
                  seg.waitingHint &&
                  (seg.messages.length > 0 || seg.processNodes.length === 0)
                "
                role="status"
                aria-live="polite"
                data-testid="segment-live-waiting"
                class="pl-9"
              >
                <div
                  class="inline-flex max-w-full items-center gap-2 rounded-xl bg-[#EFF6FF]/80 border border-[#DBEAFE] px-3 py-1.5 text-[12px] text-[#1D4ED8]"
                >
                  <span
                    class="w-3 h-3 rounded-full border-[1.75px] border-[#93C5FD] border-t-[#2563EB] animate-spin shrink-0"
                    aria-hidden="true"
                  ></span>
                  <span class="font-medium truncate">{{ seg.waitingHint }}</span>
                  <span class="atoms-pulse-dots inline-flex items-center gap-0.5 shrink-0" aria-hidden="true">
                    <span></span>
                    <span></span>
                    <span></span>
                  </span>
                </div>
              </div>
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
          <span class="truncate">{{ displayLiveStatus }}</span>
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
          class="w-full resize-none bg-transparent px-1 pt-0.5 text-[14px] leading-[1.55] text-[#171717] placeholder:text-[#9CA3AF] focus:outline-none min-h-[52px] disabled:cursor-not-allowed disabled:opacity-65"
          :placeholder="
            loading
              ? '历史对话加载中，请稍候…'
              : stopping
                ? '正在终止任务，结束后可继续发送…'
                : mode === 'slides'
                  ? '按 Return 发送消息…'
                  : '按 Return 发送消息…（输入 @ 可指定团队成员）'
          "
          :disabled="composerBlocked"
          @input="syncMention"
          @click="syncMention"
          @keyup="onComposerKeyup"
          @blur="activeMention = null"
          @keydown="onComposerKeydown"
        ></textarea>

        <!-- Expandable Mode & Model Row -->
        <div
          v-if="showOptions && !loading"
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
              :aria-expanded="showOptions && !loading"
              title="切换模式与模型"
              :disabled="loading"
              class="h-8 w-8 rounded-full flex items-center justify-center text-[#52525B] hover:text-[#171717] hover:bg-[#F4F4F5] disabled:opacity-50 disabled:cursor-not-allowed transition shrink-0"
              :class="showOptions && !loading ? 'bg-[#F4F4F5] text-[#171717]' : ''"
              @click="showOptions = !showOptions"
            >
              <svg class="w-[17px] h-[17px]" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9">
                <path stroke-linecap="round" stroke-linejoin="round" d="M12 5v14M5 12h14" />
              </svg>
            </button>

            <button
              type="button"
              :disabled="loading"
              class="text-[12px] text-[#71717A] hover:text-[#171717] px-2 py-1 rounded-lg hover:bg-[#F4F4F5] disabled:opacity-50 disabled:cursor-not-allowed transition whitespace-nowrap"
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
            <!-- Send button -->
            <button
              v-if="!runActive && !stopping"
              type="button"
              data-testid="chat-send-button"
              :aria-label="loading ? '历史对话加载中' : '发送消息'"
              :aria-busy="loading ? 'true' : undefined"
              :title="loading ? '历史对话加载中，加载完成后可发送' : '发送消息'"
              class="h-9 w-9 rounded-full flex items-center justify-center transition shrink-0"
              :class="
                !loading && input.trim()
                  ? 'bg-[#171717] text-white hover:bg-[#27272A] cursor-pointer'
                  : 'bg-[#D4D4D8] text-white cursor-not-allowed'
              "
              :disabled="loading || !input.trim()"
              @click="submit"
            >
              <span
                v-if="loading"
                class="w-4 h-4 rounded-full border-2 border-white/40 border-t-white animate-spin"
                aria-hidden="true"
              ></span>
              <svg v-else class="w-[17px] h-[17px]" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2">
                <path stroke-linecap="round" stroke-linejoin="round" d="M12 19V5M5 12l7-7 7 7" />
              </svg>
            </button>

            <!-- Stop button -->
            <button
              v-else
              type="button"
              data-testid="chat-stop-button"
              :aria-label="stopping ? '正在暂停' : '停止运行'"
              :aria-busy="stopping ? 'true' : undefined"
              :title="stopping ? '正在暂停当前任务…' : '停止当前任务'"
              :disabled="stopping"
              class="h-9 w-9 rounded-full flex items-center justify-center transition shrink-0"
              :class="
                stopping
                  ? 'bg-[#3F3F46] text-white cursor-wait opacity-90'
                  : 'bg-[#171717] text-white hover:bg-[#27272A] cursor-pointer'
              "
              @click="!stopping && emit('stop')"
            >
              <span
                v-if="stopping"
                class="w-4 h-4 rounded-full border-2 border-white/30 border-t-white animate-spin"
                aria-hidden="true"
              ></span>
              <span v-else class="w-3 h-3 rounded-[3px] bg-white"></span>
            </button>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
