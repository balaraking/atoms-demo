<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { useRouter } from "vue-router";

import { getProject, getRunStatus, listModels, stopProject } from "../api";
import { buildAutofixBody, readByok } from "../byok";
import { didTurnStart, useAguiStore } from "../stores/agui";
import ChatPanel from "../components/ChatPanel.vue";
import EditorPane from "../components/EditorPane.vue";
import PreviewPane from "../components/PreviewPane.vue";
import TerminalPane from "../components/TerminalPane.vue";
import VersionsPane from "../components/VersionsPane.vue";
import { parseSSEStream } from "../sse";
import { usePendingStore } from "../stores/pending";
import type { PreviewError, ProjectDetail } from "../types";

const props = defineProps<{ pid: string }>();
const router = useRouter();
const agui = useAguiStore();
const pending = usePendingStore();

const detail = ref<ProjectDetail | null>(null);
const userEntries = ref<{ key: number; text: string; turn: number }[]>([]);
const mode = ref<"engineer" | "team">("engineer");
const model = ref("");
const models = ref<string[]>([]);
const tab = ref<"preview" | "terminal" | "editor" | "versions">("preview");
const loadError = ref("");

let pollTimer: ReturnType<typeof setTimeout> | null = null;
let userSeq = 0;

const hasByok = computed(() => {
  try {
    return Boolean(sessionStorage.getItem("atoms:byok"));
  } catch {
    return false;
  }
});

async function loadDetail() {
  const d = await getProject(props.pid);
  detail.value = d;
  mode.value = (d.project.mode as "engineer" | "team") || "engineer";
  model.value = d.project.model || "";
  // 历史回放：user 行进聊天气泡，assistant 行 events_json 过同一 dispatch（Terminal 完整还原）
  agui.reset();
  // 用户条目带轮次：第 i 条 user 行属于第 i 轮（每次发送落一行 user）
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
        await loadDetail(); // 轮次结束：拉全量并回放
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
  // 待发消息属于"下一轮"：RUN_STARTED 时 turnCount 会自增到同一个数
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
      return; // 未落库：不重载（保留用户气泡与报错，评审 I3）
    }
    for await (const frame of parseSSEStream(res)) {
      frames.push(frame);
      agui.dispatch(frame);
    }
  } catch {
    agui.dispatch({ type: "RUN_ERROR", message: "连接中断" });
    return; // 未落库：保留本地状态
  } finally {
    // 只有真的开跑过（RUN_STARTED）服务端才有这轮的落库记录，才值得重载回放；
    // 预检拒绝（预算/网关/忙碌）只有单帧 RUN_ERROR，重载会把用户气泡和报错一起清掉（评审 I3）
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
  // Auto-Fix 也要带 BYOK（评审 I5）：否则配了自带 Key 的用户在这里会吃服务端预算
  await sendChat(buildAutofixBody(mode.value, model.value || null, errors, readByok()));
}

/** 手动保存 / 版本回滚之后：刷新文件树与版本列表，并让预览整体重载 */
async function onWorkspaceChanged() {
  await loadDetail();
  agui.requestPreviewReload();
}

onMounted(async () => {
  try {
    models.value = (await listModels()).models;
  } catch {
    models.value = [];
  }
  try {
    await loadDetail();
  } catch {
    loadError.value = "项目加载失败";
    return;
  }
  // 首条消息待发（首页带来；sessionStorage 防误刷新丢失）
  const first = pending.take(props.pid);
  if (first) {
    await sendChat({
      message: first,
      mode: mode.value,
      model: model.value || null,
      byok: readByok(), // 首条消息同样要带 BYOK（评审 I5）
    });
  }
});

onBeforeUnmount(stopPolling);

function fmtDuration(ms: number | null): string {
  if (ms == null) return "";
  return `${(ms / 1000).toFixed(1)}s`;
}

function fmtTokens(n: number | null): string {
  if (n == null) return "";
  return n.toLocaleString() + " tokens";
}
</script>

<template>
  <div class="h-[calc(100vh-53px)] flex flex-col">
    <!-- 顶栏 -->
    <div class="flex items-center gap-3 px-4 py-2 border-b border-neutral-200 dark:border-neutral-800 bg-white/80 dark:bg-neutral-900/80 backdrop-blur">
      <button class="text-neutral-400 hover:text-neutral-700 dark:hover:text-neutral-200 text-sm" @click="router.push('/')">←</button>
      <h1 class="font-semibold text-sm truncate max-w-[240px]">
        {{ detail?.project.name || "…" }}
      </h1>
      <span v-if="agui.turnStats" class="text-[11px] text-neutral-400 hidden sm:inline">
        v{{ agui.turnStats.versionSeq }} · {{ fmtDuration(agui.turnStats.durationMs) }}
        <template v-if="agui.turnStats.tokens"> · {{ fmtTokens(agui.turnStats.tokens) }}</template>
      </span>
      <span v-if="agui.runActive" class="text-[11px] text-violet-500 flex items-center gap-1.5">
        <span class="w-1.5 h-1.5 rounded-full bg-violet-500 animate-pulse"></span>
        运行中
      </span>
      <a
        v-if="detail"
        :href="`/api/projects/${pid}/export`"
        class="ml-auto text-xs px-2.5 py-1.5 rounded-lg border border-neutral-200 dark:border-neutral-700 hover:border-violet-400 text-neutral-600 dark:text-neutral-300"
      >
        ⬇ 下载
      </a>
    </div>

    <p v-if="loadError" class="p-6 text-red-500 text-sm">{{ loadError }}</p>

    <!-- 双栏 -->
    <div v-else class="flex-1 grid md:grid-cols-[minmax(360px,42%)_1fr] overflow-hidden">
      <div class="border-r border-neutral-200 dark:border-neutral-800 overflow-hidden">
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
      </div>

      <div class="flex flex-col overflow-hidden">
        <div class="flex items-center gap-1 px-3 py-2 border-b border-neutral-200 dark:border-neutral-800 bg-white/60 dark:bg-neutral-900/60 text-sm">
          <button
            v-for="t in ['preview', 'terminal', 'editor', 'versions'] as const"
            :key="t"
            class="px-3 py-1.5 rounded-lg font-medium transition"
            :class="tab === t ? 'bg-neutral-200/80 dark:bg-neutral-800 text-violet-600 dark:text-violet-400' : 'text-neutral-500 hover:text-neutral-700 dark:hover:text-neutral-300'"
            @click="tab = t"
          >
            {{ { preview: '预览', terminal: 'Terminal', editor: 'Editor', versions: 'Versions' }[t] }}
          </button>
        </div>
        <div class="flex-1 overflow-hidden">
          <PreviewPane v-show="tab === 'preview'" :pid="pid" @autofix="onAutofix" />
          <TerminalPane v-show="tab === 'terminal'" />
          <EditorPane
            v-show="tab === 'editor'"
            :pid="pid"
            :files="detail?.files ?? []"
            :disabled="agui.runActive"
            @saved="onWorkspaceChanged"
          />
          <VersionsPane
            v-show="tab === 'versions'"
            :pid="pid"
            :versions="detail?.versions ?? []"
            :disabled="agui.runActive"
            @restored="onWorkspaceChanged"
          />
        </div>
      </div>
    </div>
  </div>
</template>
