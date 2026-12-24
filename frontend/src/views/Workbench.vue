<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { useRouter } from "vue-router";

import { getProject, getRunStatus, listModels, stopProject } from "../api";
import { buildAutofixBody, readByok } from "../byok";
import ApiConfigModal from "../components/ApiConfigModal.vue";
import ChatPanel from "../components/ChatPanel.vue";
import EditorPane from "../components/EditorPane.vue";
import PreviewPane from "../components/PreviewPane.vue";
import TerminalPane from "../components/TerminalPane.vue";
import VersionsPane from "../components/VersionsPane.vue";
import { parseSSEStream } from "../sse";
import { didTurnStart, useAguiStore } from "../stores/agui";
import { useByokStore } from "../stores/byok";
import { usePendingStore } from "../stores/pending";
import type { PreviewError, ProjectDetail } from "../types";

const props = defineProps<{ pid: string }>();
const router = useRouter();
const agui = useAguiStore();
const pending = usePendingStore();
const byok = useByokStore();

const detail = ref<ProjectDetail | null>(null);
const userEntries = ref<{ key: number; text: string; turn: number }[]>([]);
const mode = ref<"engineer" | "team">("engineer");
const model = ref("");
const models = ref<string[]>([]);
const tab = ref<"preview" | "editor" | "terminal" | "versions">("preview");
const loadError = ref("");
const chatCollapsed = ref(false);
const previewMobile = ref(false);
const previewReloadTick = ref(0);

let pollTimer: ReturnType<typeof setTimeout> | null = null;
let userSeq = 0;

const hasByok = computed(() => byok.configured);

async function loadDetail() {
  const d = await getProject(props.pid);
  detail.value = d;
  loadError.value = "";
  mode.value = (d.project.mode as "engineer" | "team") || "engineer";
  model.value = d.project.model || "";
  agui.reset();
  userEntries.value = d.messages
    .filter((m) => m.role === "user")
    .map((m, i) => ({ key: m.id, text: m.content, turn: i + 1 }));
  for (const m of d.messages) {
    if (m.role === "assistant") {
      agui.replayEvents(m.events_json);
    }
  }
  if (d.run.active) {
    agui.runActive = true;
    startPolling();
  }
}

function startPolling() {
  stopPolling();
  pollTimer = setTimeout(async () => {
    try {
      const status = await getRunStatus(props.pid);
      if (!status.active) {
        await loadDetail();
        return;
      }
    } catch {
      /* 网络抖动继续轮询 */
    }
    startPolling();
  }, 3000);
}

function stopPolling() {
  if (pollTimer) {
    clearTimeout(pollTimer);
    pollTimer = null;
  }
}

async function sendChat(payload: {
  message: string;
  mode: "engineer" | "team";
  model: string | null;
  byok?: any;
  bugfix?: boolean;
  error_context?: any;
}) {
  userEntries.value.push({
    key: --userSeq,
    text: payload.message,
    turn: agui.turnCount + 1,
  });
  const frames: Record<string, any>[] = [];
  try {
    const res = await fetch(`/api/projects/${props.pid}/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      agui.dispatch({
        type: "RUN_ERROR",
        message: res.status === 409 ? "该项目已有进行中的任务" : `请求失败（${res.status}）`,
      });
      return;
    }
    for await (const frame of parseSSEStream(res)) {
      frames.push(frame);
      agui.dispatch(frame);
    }
  } catch {
    agui.dispatch({ type: "RUN_ERROR", message: "连接中断" });
    return;
  } finally {
    if (didTurnStart(frames)) {
      await loadDetail();
    }
  }
}

async function onSend(payload: { message: string; mode: "engineer" | "team"; model: string | null; byok?: any }) {
  mode.value = payload.mode;
  await sendChat(payload);
}

async function onStop() {
  try {
    await stopProject(props.pid);
  } catch {
    /* 404 = 已结束 */
  }
}

async function onAutofix(errors: PreviewError[]) {
  await sendChat(buildAutofixBody(mode.value, model.value || null, errors, readByok()));
}

async function onWorkspaceChanged() {
  await loadDetail();
  agui.requestPreviewReload();
}

onMounted(async () => {
  byok.refresh();
  try {
    models.value = (await listModels()).models;
  } catch {
    models.value = [];
  }
  try {
    await loadDetail();
  } catch {
    loadError.value = "后端暂未连接";
    return;
  }
  const first = pending.take(props.pid);
  if (first) {
    await sendChat({
      message: first,
      mode: mode.value,
      model: model.value || null,
      byok: readByok(),
    });
  }
});

onBeforeUnmount(stopPolling);

function fmtDuration(ms: number | null): string {
  if (ms == null) return "";
  return `${(ms / 1000).toFixed(1)}s`;
}
</script>

<template>
  <div class="h-screen w-full flex flex-col bg-[#F7F7F8] text-[#171717] overflow-hidden">
    <!-- Unified Atoms Top Bar (matches image_0b17abc3.png & image_ee120d4b.png) -->
    <header class="h-12 px-3 flex items-center gap-3 shrink-0 bg-[#F7F7F8]">
      <!-- Left Zone: Brand + Project Name + History & Collapse Chat Controls -->
      <div
        class="flex items-center justify-between gap-2 shrink-0 transition-all"
        :class="chatCollapsed ? 'w-auto' : 'w-auto md:w-[36%] lg:w-[34%] md:min-w-[330px] md:max-w-[440px]'"
      >
        <div class="flex items-center gap-2 min-w-0">
          <button
            type="button"
            aria-label="返回首页"
            title="返回首页"
            class="w-7 h-7 rounded-full bg-[#171717] flex items-center justify-center shrink-0 hover:opacity-90 transition"
            @click="router.push('/')"
          >
            <svg class="w-4 h-4 text-white" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <circle cx="9.2" cy="9.2" r="3.4" />
              <circle cx="15.4" cy="14.8" r="2.5" />
              <circle cx="15.8" cy="8.4" r="1.6" />
            </svg>
          </button>

          <button
            type="button"
            class="inline-flex items-center gap-1 min-w-0 px-1.5 py-1 rounded-lg hover:bg-[#EAEAEF] transition text-left"
            @click="router.push('/')"
          >
            <h1 class="text-[14px] font-semibold text-[#171717] truncate max-w-[180px] sm:max-w-[220px]">
              {{ detail?.project.name || (loadError ? `项目 ${pid}` : "加载中…") }}
            </h1>
            <svg class="w-3.5 h-3.5 text-[#8E8E93] shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <path stroke-linecap="round" stroke-linejoin="round" d="M6 9l6 6 6-6" />
            </svg>
          </button>
        </div>

        <div class="flex items-center gap-1 shrink-0">
          <button
            type="button"
            aria-label="查看版本历史"
            title="版本历史"
            class="h-7 w-7 rounded-lg flex items-center justify-center transition"
            :class="tab === 'versions' ? 'bg-[#E9E9EC] text-[#171717]' : 'text-[#71717A] hover:text-[#171717] hover:bg-[#EAEAEF]'"
            @click="tab = 'versions'"
          >
            <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
              <path stroke-linecap="round" stroke-linejoin="round" d="M3 12a9 9 0 103-6.7L3 8m0-5v5h5" />
              <path stroke-linecap="round" stroke-linejoin="round" d="M12 7v5l3 2" />
            </svg>
          </button>

          <button
            type="button"
            :aria-label="chatCollapsed ? '展开对话面板' : '收起对话面板'"
            :title="chatCollapsed ? '展开对话面板' : '收起对话面板'"
            class="hidden md:flex h-7 w-7 rounded-lg items-center justify-center text-[#71717A] hover:text-[#171717] hover:bg-[#EAEAEF] transition"
            @click="chatCollapsed = !chatCollapsed"
          >
            <svg
              class="w-4 h-4 transition-transform"
              :class="chatCollapsed ? 'rotate-180' : ''"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="1.8"
            >
              <path stroke-linecap="round" stroke-linejoin="round" d="M11 17l-5-5 5-5M18 17l-5-5 5-5" />
            </svg>
          </button>
        </div>
      </div>

      <!-- Right Zone: Segmented View Tabs + Preview Toolbar + Actions -->
      <div class="flex-1 min-w-0 flex items-center justify-between gap-2">
        <!-- Segmented Pill Switcher (mirrors 预览 / 代码 / 终端 / 版本) -->
        <div class="inline-flex items-center gap-0.5 p-1 rounded-xl bg-[#ECECEF]" role="tablist" aria-label="工作区视图切换">
          <button
            type="button"
            role="tab"
            :aria-selected="tab === 'preview'"
            class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[13px] transition whitespace-nowrap"
            :class="
              tab === 'preview'
                ? 'bg-white text-[#171717] font-medium shadow-[0_1px_2px_rgba(0,0,0,0.06)]'
                : 'text-[#52525B] hover:text-[#171717]'
            "
            @click="tab = 'preview'"
          >
            <svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
              <path stroke-linecap="round" stroke-linejoin="round" d="M2.04 12.32a1 1 0 010-.64C3.42 7.51 7.36 4.5 12 4.5s8.58 3.01 9.96 7.18a1 1 0 010 .64C20.58 16.49 16.64 19.5 12 19.5S3.42 16.49 2.04 12.32z" />
              <circle cx="12" cy="12" r="2.8" />
            </svg>
            <span v-if="tab === 'preview'">预览</span>
          </button>

          <button
            type="button"
            role="tab"
            :aria-selected="tab === 'editor'"
            class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[13px] transition whitespace-nowrap"
            :class="
              tab === 'editor'
                ? 'bg-white text-[#171717] font-medium shadow-[0_1px_2px_rgba(0,0,0,0.06)]'
                : 'text-[#52525B] hover:text-[#171717]'
            "
            @click="tab = 'editor'"
          >
            <svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
              <path stroke-linecap="round" stroke-linejoin="round" d="M8 9l-4 3 4 3M16 9l4 3-4 3M13.5 6l-3 12" />
            </svg>
            <span v-if="tab === 'editor'">代码</span>
          </button>

          <button
            type="button"
            role="tab"
            :aria-selected="tab === 'terminal'"
            class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[13px] transition whitespace-nowrap"
            :class="
              tab === 'terminal'
                ? 'bg-white text-[#171717] font-medium shadow-[0_1px_2px_rgba(0,0,0,0.06)]'
                : 'text-[#52525B] hover:text-[#171717]'
            "
            @click="tab = 'terminal'"
          >
            <svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
              <rect x="3" y="4" width="18" height="16" rx="2.5" />
              <path stroke-linecap="round" stroke-linejoin="round" d="M7 9l3 3-3 3M13 15h4" />
            </svg>
            <span v-if="tab === 'terminal'">终端</span>
            <span v-if="agui.runActive" class="w-1.5 h-1.5 rounded-full bg-[#2563EB]"></span>
          </button>

          <button
            type="button"
            role="tab"
            :aria-selected="tab === 'versions'"
            class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[13px] transition whitespace-nowrap"
            :class="
              tab === 'versions'
                ? 'bg-white text-[#171717] font-medium shadow-[0_1px_2px_rgba(0,0,0,0.06)]'
                : 'text-[#52525B] hover:text-[#171717]'
            "
            @click="tab = 'versions'"
          >
            <svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
              <circle cx="12" cy="12" r="9" />
              <path stroke-linecap="round" stroke-linejoin="round" d="M12 7v5l3 2" />
            </svg>
            <span v-if="tab === 'versions'">版本</span>
          </button>
        </div>

        <!-- Contextual Preview URL & Viewport Controls (mirrors image_ee120d4b.png center bar) -->
        <div v-if="tab === 'preview'" class="hidden lg:flex items-center gap-2">
          <button
            type="button"
            :aria-label="previewMobile ? '切换到桌面视口' : '切换到手机视口'"
            :title="previewMobile ? '切换到桌面视口' : '切换到手机视口'"
            class="h-8 w-8 rounded-lg flex items-center justify-center transition"
            :class="previewMobile ? 'bg-white border border-[#E6E6EA] text-[#171717]' : 'text-[#52525B] hover:bg-[#EAEAEF] hover:text-[#171717]'"
            @click="previewMobile = !previewMobile"
          >
            <svg v-if="!previewMobile" class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75">
              <rect x="3" y="4" width="18" height="12" rx="2" />
              <path stroke-linecap="round" d="M8 20h8M12 16v4" />
            </svg>
            <svg v-else class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75">
              <rect x="6" y="2.5" width="12" height="19" rx="2.5" />
              <path stroke-linecap="round" d="M11 18h2" />
            </svg>
          </button>

          <div class="h-8 px-2.5 rounded-xl bg-white border border-[#E6E6EA] flex items-center gap-2 text-[12px] text-[#52525B]">
            <button
              type="button"
              aria-label="刷新预览"
              title="刷新预览"
              class="text-[#71717A] hover:text-[#171717] transition"
              @click="previewReloadTick++"
            >
              <svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <path stroke-linecap="round" stroke-linejoin="round" d="M21 12a9 9 0 11-2.64-6.36L21 8m0-5v5h-5" />
              </svg>
            </button>
            <svg class="w-3.5 h-3.5 text-[#71717A]" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
              <path stroke-linecap="round" stroke-linejoin="round" d="M3 10.5L12 3l9 7.5V20a1 1 0 01-1 1h-5.5v-6.5h-5V21H4a1 1 0 01-1-1v-9.5z" />
            </svg>
            <span class="min-w-[96px] text-center text-[#27272A] font-medium">首页</span>
          </div>

          <a
            :href="`/preview/${pid}/`"
            target="_blank"
            aria-label="在新窗口打开预览"
            title="新窗口打开（受 CSP sandbox 隔离）"
            class="h-8 w-8 rounded-lg flex items-center justify-center text-[#52525B] hover:bg-[#EAEAEF] hover:text-[#171717] transition"
          >
            <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
              <path stroke-linecap="round" stroke-linejoin="round" d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 01-1 1H5a1 1 0 01-1-1V7a1 1 0 011-1h5" />
            </svg>
          </a>
        </div>

        <!-- Right Status & Action Controls -->
        <div class="flex items-center gap-2 shrink-0">
          <span v-if="agui.turnStats && !agui.runActive" class="hidden xl:inline text-[12px] text-[#71717A] tabular-nums">
            v{{ agui.turnStats.versionSeq }} · {{ fmtDuration(agui.turnStats.durationMs) }}
          </span>

          <span
            v-if="agui.runActive"
            class="inline-flex items-center gap-1.5 h-8 px-3 rounded-full bg-[#EFF4FF] border border-[#BFDBFE] text-[12px] font-medium text-[#2563EB] whitespace-nowrap"
          >
            <span>正在运行智能体</span>
            <span class="w-1.5 h-1.5 rounded-full bg-[#2563EB] animate-pulse"></span>
          </span>

          <span v-else-if="loadError" class="hidden sm:inline text-[12px] text-[#8E8E93]">
            {{ loadError }}
          </span>

          <button
            type="button"
            class="h-8 px-3 rounded-full text-[12px] font-medium border transition whitespace-nowrap"
            :class="
              hasByok
                ? 'bg-[#ECFDF5] border-[#BBF7D0] text-[#15803D] hover:bg-[#DCFCE7]'
                : 'bg-white border-[#3B82F6]/45 text-[#2563EB] hover:bg-[#EFF6FF]'
            "
            @click="byok.openModal()"
          >
            {{ hasByok ? `API · ${byok.hostLabel}` : "配置 API Key" }}
          </button>

          <a
            :href="`/api/projects/${pid}/export`"
            class="h-8 px-3.5 rounded-xl text-[12px] font-medium bg-[#6393F8] hover:bg-[#4F83F5] text-white inline-flex items-center justify-center transition whitespace-nowrap"
          >
            导出
          </a>
        </div>
      </div>
    </header>

    <!-- Dual-Pane Body: Left Chat + Right Rounded Workspace Card -->
    <div class="flex-1 flex min-h-0 overflow-hidden pb-2.5 pr-2.5 pl-1">
      <!-- Left Chat Pane -->
      <section
        v-if="!chatCollapsed"
        class="w-full md:w-[36%] lg:w-[34%] md:min-w-[330px] md:max-w-[440px] shrink-0 overflow-hidden"
        aria-label="智能体对话"
      >
        <ChatPanel
          :pid="pid"
          :user-entries="userEntries"
          :messages="agui.messages"
          :reasoning-text="agui.reasoningText"
          :reasoning-active="agui.reasoningActive"
          :run-active="agui.runActive"
          :last-run-error="agui.lastRunError"
          :mode="mode"
          :models="models"
          :model="model"
          :has-byok="hasByok"
          @send="onSend"
          @stop="onStop"
          @update="(u: any) => { if (u.mode) mode = u.mode; if (u.model !== undefined) model = u.model }"
        />
      </section>

      <!-- Right Elevated Rounded Workspace Card (blue outline when running, matches image_0b17abc3.png) -->
      <section
        class="hidden md:flex flex-1 min-w-0 flex-col rounded-[18px] bg-white overflow-hidden transition-all"
        :class="
          agui.runActive
            ? 'border-[1.5px] border-[#4B83F6] shadow-[0_0_0_3px_rgba(75,131,246,0.08)]'
            : 'border border-[#E6E6EA] shadow-[0_2px_12px_rgba(0,0,0,0.02)]'
        "
        aria-label="项目工作区"
      >
        <PreviewPane
          v-show="tab === 'preview'"
          :pid="pid"
          :mobile="previewMobile"
          :reload-tick="previewReloadTick"
          @autofix="onAutofix"
        />
        <EditorPane
          v-show="tab === 'editor'"
          :pid="pid"
          :files="detail?.files ?? []"
          :disabled="agui.runActive"
          @saved="onWorkspaceChanged"
        />
        <TerminalPane v-show="tab === 'terminal'" />
        <VersionsPane
          v-show="tab === 'versions'"
          :pid="pid"
          :versions="detail?.versions ?? []"
          :disabled="agui.runActive"
          @restored="onWorkspaceChanged"
        />
      </section>
    </div>

    <ApiConfigModal :models="models" />
  </div>
</template>
