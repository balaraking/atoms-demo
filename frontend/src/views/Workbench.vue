<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";

import {
  AUTO_FIX_DEBOUNCE_MS,
  MAX_AUTO_FIX_ATTEMPTS,
  buildSandboxUnreachableError,
  evaluateAutoFixDecision,
  summarizeAutoFixReason,
  type AutoFixStatus,
} from "../autoFixState";
import { buildAutofixBody, readByok, type ByokConfig } from "../byok";
import ApiConfigModal from "../components/ApiConfigModal.vue";
import ChatPanel from "../components/ChatPanel.vue";
import EditorPane from "../components/EditorPane.vue";
import HomeBrandButton from "../components/HomeBrandButton.vue";
import PreviewPane from "../components/PreviewPane.vue";
import ProjectTitle from "../components/ProjectTitle.vue";
import TerminalPane from "../components/TerminalPane.vue";
import VersionsPane from "../components/VersionsPane.vue";
import { useProjectRun } from "../composables/useProjectRun";
import { useSandbox } from "../composables/useSandbox";
import { resolvePreviewPageLabel, type PreviewPageMeta } from "../previewState";
import {
  buildPreviewBaseUrl,
  isDynamicProjectFiles,
  resolveEffectivePreviewMode,
  resolveSandboxAutoAction,
  shouldShowSandboxConsoleTab,
  type SandboxAutoTrigger,
} from "../sandboxState";
import { useAguiStore } from "../stores/agui";
import { useByokStore } from "../stores/byok";
import type { ChatUpdatePayload, Mode, PreviewError, PreviewModePreference } from "../types";

const props = defineProps<{ pid: string }>();
const agui = useAguiStore();
const byok = useByokStore();

const hasByok = computed(() => byok.configured);

const {
  detail,
  loading,
  stopping,
  userEntries,
  mode,
  model,
  models,
  loadError,
  loadDetail,
  sendChat,
  stop,
} = useProjectRun(() => props.pid);
const isProjectLoading = computed(() => loading.value && !detail.value && !loadError.value);
const projectTitle = computed(
  () => detail.value?.project.name || (loadError.value ? `项目 ${props.pid}` : "加载中…"),
);
const tab = ref<"preview" | "editor" | "terminal" | "versions">("preview");
const chatCollapsed = ref(false);
const previewMobile = ref(false);
const previewReloadTick = ref(0);
const previewPreference = ref<PreviewModePreference>("auto");
const userManuallyStopped = ref(false);
const pendingBuildAutoSync = ref(false);
const autoSyncInFlight = ref(false);

const gatewayReady = computed(() => hasByok.value || byok.envConfigured);
const autoFixArmed = ref(false);
const autoFixStatus = ref<AutoFixStatus>("idle");
const autoFixAttempts = ref(0);
const autoFixReason = ref("");
const autoFixIsBlank = ref(false);
const userStoppedRun = ref(false);
const sandboxUnreachableReported = ref(false);
let autoFixTimer: ReturnType<typeof setTimeout> | null = null;

function clearAutoFixTimer() {
  if (autoFixTimer) {
    clearTimeout(autoFixTimer);
    autoFixTimer = null;
  }
}

function resetAutoFixCycle() {
  clearAutoFixTimer();
  autoFixArmed.value = false;
  autoFixStatus.value = "idle";
  autoFixAttempts.value = 0;
  autoFixReason.value = "";
  autoFixIsBlank.value = false;
  userStoppedRun.value = false;
  sandboxUnreachableReported.value = false;
}

const sandbox = useSandbox(
  () => props.pid,
  () => agui.runActive,
);

const isDynamicProject = computed(() => isDynamicProjectFiles(detail.value?.files ?? []));
const showConsoleTab = computed(() =>
  shouldShowSandboxConsoleTab({
    sandboxStatus: sandbox.status.value?.status,
    isDynamicProject: isDynamicProject.value,
    hasLogs: sandbox.logs.value.length > 0,
    currentlyViewing: tab.value === "terminal",
  }),
);
const previewPageMeta = ref<PreviewPageMeta>({ title: "", path: "", hash: "" });
const previewPageLabel = computed(() =>
  resolvePreviewPageLabel({
    title: previewPageMeta.value.title,
    path: previewPageMeta.value.path,
    hash: previewPageMeta.value.hash,
    projectTitle: projectTitle.value,
  }),
);
const consoleHintText = computed(() => {
  const status = sandbox.status.value?.status;
  if (status === "running") return "沙箱已运行，点此查看日志";
  if (status === "starting") return "沙箱启动中，点此查看日志";
  if (status === "error") return "沙箱异常，点此查看日志";
  return "点此查看沙箱日志";
});
const consoleHintVisible = ref(false);
let consoleHintTimer: ReturnType<typeof setTimeout> | null = null;
let hintedForSession = false;

function hideConsoleHint() {
  consoleHintVisible.value = false;
  if (consoleHintTimer) {
    clearTimeout(consoleHintTimer);
    consoleHintTimer = null;
  }
}

function triggerConsoleHint() {
  if (tab.value === "terminal" || hintedForSession) return;
  hintedForSession = true;
  consoleHintVisible.value = true;
  if (consoleHintTimer) clearTimeout(consoleHintTimer);
  consoleHintTimer = setTimeout(() => {
    consoleHintVisible.value = false;
    consoleHintTimer = null;
  }, 10000);
}

function openConsoleTab() {
  hideConsoleHint();
  tab.value = "terminal";
}

const activePreviewChannel = computed(() =>
  resolveEffectivePreviewMode({
    preference: previewPreference.value,
    sandboxStatus: sandbox.status.value?.status,
    sandboxPreviewReady: Boolean(sandbox.status.value?.preview_ready),
    isDynamicProject: isDynamicProject.value,
  }),
);

const externalPreviewUrl = computed(() =>
  buildPreviewBaseUrl(
    props.pid,
    activePreviewChannel.value === "sandbox" ? "sandbox" : "static",
  ),
);

async function onStartSandbox() {
  userManuallyStopped.value = false;
  const res = await sandbox.start();
  if (res?.preview_ready) {
    previewReloadTick.value++;
  }
}

async function onRestartSandbox() {
  userManuallyStopped.value = false;
  const res = await sandbox.restart();
  if (res?.preview_ready) {
    previewReloadTick.value++;
  }
}

async function onStopSandbox() {
  userManuallyStopped.value = true;
  await sandbox.stop();
}

async function onExecSandbox(command: string) {
  await sandbox.exec(command);
}

async function syncDynamicSandbox(trigger: SandboxAutoTrigger) {
  if (autoSyncInFlight.value) return;
  const files = detail.value?.files ?? [];
  const action = resolveSandboxAutoAction({
    files,
    sandboxStatus: sandbox.status.value?.status,
    sandboxLoading: sandbox.loading.value,
    previewPreference: previewPreference.value,
    runActive: agui.runActive,
    actionBusy: sandbox.actionBusy.value,
    userManuallyStopped: userManuallyStopped.value,
    trigger,
  });
  if (action === "none") return;
  pendingBuildAutoSync.value = false;
  autoSyncInFlight.value = true;
  try {
    const res = action === "restart" ? await sandbox.restart() : await sandbox.start();
    if (res?.preview_ready) {
      previewReloadTick.value++;
    }
  } finally {
    autoSyncInFlight.value = false;
  }
}

watch(
  () => props.pid,
  () => {
    userManuallyStopped.value = false;
    pendingBuildAutoSync.value = false;
    resetAutoFixCycle();
    previewPageMeta.value = { title: "", path: "", hash: "" };
    hintedForSession = false;
    hideConsoleHint();
    if (tab.value === "terminal") {
      tab.value = "preview";
    }
  },
);

watch(
  showConsoleTab,
  (visible, prevVisible) => {
    if (visible && !prevVisible) {
      triggerConsoleHint();
    } else if (!visible) {
      hintedForSession = false;
      hideConsoleHint();
    }
  },
);

watch(
  () => sandbox.status.value?.status,
  (nextStatus, prevStatus) => {
    if (
      (nextStatus === "starting" || nextStatus === "running" || nextStatus === "error") &&
      nextStatus !== prevStatus &&
      prevStatus !== "starting" &&
      prevStatus !== "running"
    ) {
      triggerConsoleHint();
    } else if (nextStatus === "stopped") {
      hintedForSession = false;
      hideConsoleHint();
    }
  },
);

onBeforeUnmount(() => {
  hideConsoleHint();
  clearAutoFixTimer();
});

watch(
  () => agui.runActive,
  (active, prevActive) => {
    if (active && !prevActive) {
      clearAutoFixTimer();
      sandboxUnreachableReported.value = false;
      return;
    }
    if (prevActive && !active) {
      userManuallyStopped.value = false;
      const files = detail.value?.files ?? [];
      pendingBuildAutoSync.value = !detail.value || isDynamicProjectFiles(files);
      if (pendingBuildAutoSync.value) {
        void syncDynamicSandbox("build-finished");
      }
      if (!userStoppedRun.value && !agui.lastRunError) {
        autoFixArmed.value = true;
        autoFixStatus.value = "idle";
      } else {
        autoFixArmed.value = false;
        autoFixStatus.value = "idle";
      }
    }
  },
);

watch(
  () =>
    [
      detail.value?.files ?? [],
      sandbox.status.value?.status ?? null,
      sandbox.loading.value,
      agui.runActive,
      previewPreference.value,
    ] as const,
  ([files, , sbLoading, runActive]) => {
    if (runActive || !detail.value || sbLoading) return;
    if (pendingBuildAutoSync.value) {
      if (isDynamicProjectFiles(files)) {
        void syncDynamicSandbox("build-finished");
      } else {
        pendingBuildAutoSync.value = false;
      }
      return;
    }
    void syncDynamicSandbox("load");
  },
  { flush: "post" },
);

const isSandboxBusyForAutoFix = computed(
  () =>
    autoSyncInFlight.value ||
    pendingBuildAutoSync.value ||
    sandbox.actionBusy.value !== null ||
    sandbox.status.value?.status === "starting",
);

async function runScheduledAutoFix() {
  clearAutoFixTimer();
  const decision = evaluateAutoFixDecision({
    armed: autoFixArmed.value,
    runActive: agui.runActive,
    loading: loading.value,
    stopping: stopping.value,
    sandboxBusy: isSandboxBusyForAutoFix.value,
    userStopped: userStoppedRun.value,
    gatewayReady: gatewayReady.value,
    attemptsUsed: autoFixAttempts.value,
    maxAttempts: MAX_AUTO_FIX_ATTEMPTS,
    errors: agui.errors,
  });
  if (decision !== "trigger") {
    if (decision === "exhausted") {
      autoFixStatus.value = "exhausted";
    } else if (autoFixStatus.value === "scheduled") {
      autoFixStatus.value = "idle";
    }
    return;
  }
  const errorsSnapshot = [...agui.errors];
  const nextAttempt = autoFixAttempts.value + 1;
  autoFixAttempts.value = nextAttempt;
  autoFixArmed.value = false;
  autoFixStatus.value = "fixing";
  autoFixReason.value = summarizeAutoFixReason(errorsSnapshot);
  autoFixIsBlank.value = errorsSnapshot.some((e) => e.kind === "blank-screen");
  try {
    await sendChat(
      buildAutofixBody(mode.value, model.value || null, errorsSnapshot, readByok(), {
        auto: true,
        attempt: nextAttempt,
        maxAttempts: MAX_AUTO_FIX_ATTEMPTS,
      }),
    );
  } finally {
    if (!agui.runActive && autoFixStatus.value === "fixing") {
      autoFixStatus.value = "idle";
    }
  }
}

watch(
  () =>
    [
      agui.errors.length,
      autoFixArmed.value,
      agui.runActive,
      loading.value,
      stopping.value,
      isSandboxBusyForAutoFix.value,
      userStoppedRun.value,
      gatewayReady.value,
      autoFixAttempts.value,
    ] as const,
  () => {
    const decision = evaluateAutoFixDecision({
      armed: autoFixArmed.value,
      runActive: agui.runActive,
      loading: loading.value,
      stopping: stopping.value,
      sandboxBusy: isSandboxBusyForAutoFix.value,
      userStopped: userStoppedRun.value,
      gatewayReady: gatewayReady.value,
      attemptsUsed: autoFixAttempts.value,
      maxAttempts: MAX_AUTO_FIX_ATTEMPTS,
      errors: agui.errors,
    });
    if (decision === "trigger") {
      autoFixReason.value = summarizeAutoFixReason(agui.errors);
      autoFixIsBlank.value = agui.errors.some((e) => e.kind === "blank-screen");
      if (!autoFixTimer && autoFixStatus.value !== "fixing") {
        autoFixStatus.value = "scheduled";
        autoFixTimer = setTimeout(() => {
          void runScheduledAutoFix();
        }, AUTO_FIX_DEBOUNCE_MS);
      }
      return;
    }
    if (decision === "exhausted") {
      clearAutoFixTimer();
      autoFixStatus.value = "exhausted";
      return;
    }
    if (autoFixStatus.value === "scheduled" && (agui.errors.length === 0 || userStoppedRun.value || agui.runActive)) {
      clearAutoFixTimer();
      autoFixStatus.value = "idle";
    }
  },
);

watch(
  () =>
    [
      sandbox.status.value?.status ?? null,
      autoFixArmed.value,
      agui.runActive,
      isSandboxBusyForAutoFix.value,
    ] as const,
  ([sbStatus, armed, runActive, sbBusy]) => {
    if (!armed || runActive || sbBusy || sandboxUnreachableReported.value) return;
    if (sbStatus === "error") {
      sandboxUnreachableReported.value = true;
      agui.enableErrorCollection();
      agui.reportPreviewError(
        buildSandboxUnreachableError({
          sandboxStatus: sbStatus,
          recentLogs: sandbox.logs.value.map((entry) => entry.text),
        }),
      );
    }
  },
);

function onPreviewUnreachable() {
  if (!autoFixArmed.value || agui.runActive || isSandboxBusyForAutoFix.value || sandboxUnreachableReported.value) {
    return;
  }
  sandboxUnreachableReported.value = true;
  agui.enableErrorCollection();
  agui.reportPreviewError(
    buildSandboxUnreachableError({
      sandboxStatus: sandbox.status.value?.status,
      recentLogs: sandbox.logs.value.map((entry) => entry.text),
    }),
  );
}

async function onSend(payload: {
  message: string;
  mode: Mode;
  model: string | null;
  byok?: ByokConfig;
}) {
  resetAutoFixCycle();
  mode.value = payload.mode;
  await sendChat(payload);
}

async function onStop() {
  clearAutoFixTimer();
  userStoppedRun.value = true;
  autoFixArmed.value = false;
  autoFixStatus.value = "idle";
  await stop();
}

async function onCancelAutofix() {
  clearAutoFixTimer();
  userStoppedRun.value = true;
  autoFixArmed.value = false;
  autoFixStatus.value = "idle";
  if (agui.runActive) {
    await stop();
  }
}

async function onAutofix(errors: PreviewError[]) {
  clearAutoFixTimer();
  userStoppedRun.value = false;
  autoFixAttempts.value = 0;
  autoFixArmed.value = false;
  autoFixStatus.value = "fixing";
  autoFixReason.value = summarizeAutoFixReason(errors);
  autoFixIsBlank.value = errors.some((e) => e.kind === "blank-screen");
  try {
    await sendChat(buildAutofixBody(mode.value, model.value || null, errors, readByok()));
  } finally {
    if (!agui.runActive && autoFixStatus.value === "fixing") {
      autoFixStatus.value = "idle";
    }
  }
}

async function onWorkspaceChanged() {
  userManuallyStopped.value = false;
  await loadDetail();
  await syncDynamicSandbox("workspace-changed");
  agui.requestPreviewReload();
}

function fmtDuration(ms: number | null): string {
  if (ms == null) return "";
  return `${(ms / 1000).toFixed(1)}s`;
}
</script>

<template>
  <div class="h-screen w-full flex flex-col bg-[#F7F7F8] text-[#171717] overflow-hidden">
    <!-- Unified Atoms Top Bar (matches image_0b17abc3.png & image_ee120d4b.png) -->
    <header class="relative z-30 h-12 px-3 flex items-center gap-3 shrink-0 bg-[#F7F7F8]">
      <!-- Left Zone: Brand + Project Name + History & Collapse Chat Controls -->
      <div
        class="flex items-center justify-between gap-2 shrink-0 transition-all"
        :class="chatCollapsed ? 'w-auto' : 'w-auto md:w-[36%] lg:w-[34%] md:min-w-[330px] md:max-w-[440px]'"
      >
        <div class="flex items-center gap-2 min-w-0">
          <HomeBrandButton />

          <ProjectTitle :title="projectTitle" :loading="isProjectLoading" />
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
            aria-label="预览"
            title="预览"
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
            aria-label="代码"
            title="代码"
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
            <span
              v-if="(detail?.files.length ?? 0) > 0"
              class="text-[11px] tabular-nums text-[#71717A]"
            >
              {{ detail?.files.length }}
            </span>
          </button>

          <div v-if="showConsoleTab" class="relative">
            <button
              type="button"
              role="tab"
              aria-label="控制台"
              :title="consoleHintText"
              :aria-selected="tab === 'terminal'"
              class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[13px] transition whitespace-nowrap"
              :class="
                tab === 'terminal'
                  ? 'bg-white text-[#171717] font-medium shadow-[0_1px_2px_rgba(0,0,0,0.06)]'
                  : 'text-[#52525B] hover:text-[#171717]'
              "
              @click="openConsoleTab"
            >
              <svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
                <rect x="3" y="4" width="18" height="16" rx="2.5" />
                <path stroke-linecap="round" stroke-linejoin="round" d="M7 9l3 3-3 3M13 15h4" />
              </svg>
              <span v-if="tab === 'terminal'">控制台</span>
              <span
                v-if="sandbox.status.value?.status === 'running'"
                class="relative inline-flex w-1.5 h-1.5"
                aria-hidden="true"
              >
                <span
                  v-if="consoleHintVisible && tab !== 'terminal'"
                  class="absolute inset-0 rounded-full bg-[#16A34A] opacity-75 animate-ping"
                ></span>
                <span class="relative inline-flex w-1.5 h-1.5 rounded-full bg-[#16A34A]"></span>
              </span>
              <span
                v-else-if="sandbox.status.value?.status === 'starting'"
                class="w-1.5 h-1.5 rounded-full bg-[#2563EB] animate-pulse"
                aria-hidden="true"
              ></span>
              <span
                v-else-if="sandbox.status.value?.status === 'error'"
                class="w-1.5 h-1.5 rounded-full bg-[#DC2626]"
                aria-hidden="true"
              ></span>
            </button>

            <Transition
              enter-active-class="transition duration-200 ease-out"
              enter-from-class="opacity-0 -translate-y-1"
              enter-to-class="opacity-100 translate-y-0"
              leave-active-class="transition duration-150 ease-in"
              leave-from-class="opacity-100 translate-y-0"
              leave-to-class="opacity-0 -translate-y-1"
            >
              <div
                v-if="consoleHintVisible && tab !== 'terminal'"
                role="status"
                class="absolute left-1/2 -translate-x-1/2 top-full mt-2 z-50 flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[#171717] text-white text-[11.5px] whitespace-nowrap shadow-[0_6px_20px_rgba(0,0,0,0.16)]"
              >
                <span class="absolute -top-1 left-1/2 -translate-x-1/2 w-2 h-2 rotate-45 bg-[#171717]" aria-hidden="true"></span>
                <button
                  type="button"
                  class="hover:underline underline-offset-2"
                  @click="openConsoleTab"
                >
                  {{ consoleHintText }}
                </button>
                <button
                  type="button"
                  aria-label="关闭提示"
                  class="text-white/60 hover:text-white leading-none pl-0.5"
                  @click.stop="hideConsoleHint"
                >
                  ×
                </button>
              </div>
            </Transition>
          </div>

          <button
            type="button"
            role="tab"
            aria-label="版本"
            title="版本"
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
            <span
              class="min-w-[96px] max-w-[200px] truncate text-center text-[#27272A] font-medium"
              :title="previewPageLabel"
            >
              {{ previewPageLabel }}
            </span>
          </div>

          <a
            :href="externalPreviewUrl"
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
              hasByok || byok.envConfigured
                ? 'bg-[#ECFDF5] border-[#BBF7D0] text-[#15803D] hover:bg-[#DCFCE7]'
                : 'bg-white border-[#3B82F6]/45 text-[#2563EB] hover:bg-[#EFF6FF]'
            "
            @click="byok.openModal()"
          >
            {{
              hasByok
                ? `API · ${byok.hostLabel}`
                : byok.envConfigured
                  ? `API · ${byok.effectiveHostLabel}`
                  : "配置 API Key"
            }}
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
          :loading="loading"
          :stopping="stopping"
          @send="onSend"
          @stop="onStop"
          @update="(u: ChatUpdatePayload) => { if (u.mode) mode = u.mode; if (u.model !== undefined) model = u.model }"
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
        <div class="flex-1 min-h-0 flex flex-col">
          <PreviewPane
            v-show="tab === 'preview'"
            :pid="pid"
            :files="detail?.files ?? []"
            :loading="isProjectLoading"
            :mobile="previewMobile"
            :reload-tick="previewReloadTick"
            :sandbox-status="sandbox.status.value"
            :preview-preference="previewPreference"
            :sandbox-action-busy="sandbox.actionBusy.value"
            :user-manually-stopped="userManuallyStopped"
            :auto-fix-status="autoFixStatus"
            :auto-fix-attempt="autoFixAttempts"
            :max-auto-fix-attempts="MAX_AUTO_FIX_ATTEMPTS"
            :auto-fix-reason="autoFixReason"
            :auto-fix-is-blank="autoFixIsBlank"
            :gateway-ready="gatewayReady"
            @autofix="onAutofix"
            @cancel-autofix="onCancelAutofix"
            @open-api-config="byok.openModal()"
            @preview-unreachable="onPreviewUnreachable"
            @start-sandbox="onStartSandbox"
            @switch-static="previewPreference = 'static'"
            @open-console="tab = 'terminal'"
            @page-meta="(m: PreviewPageMeta) => (previewPageMeta = m)"
          />
          <EditorPane
            v-show="tab === 'editor'"
            :pid="pid"
            :files="detail?.files ?? []"
            :disabled="agui.runActive"
            @saved="onWorkspaceChanged"
          />
          <TerminalPane
            v-show="tab === 'terminal'"
            :sandbox-status="sandbox.status.value"
            :sandbox-logs="sandbox.logs.value"
            :sandbox-action-busy="sandbox.actionBusy.value"
            :sandbox-exec-busy="sandbox.execBusy.value"
            :sandbox-last-exec="sandbox.lastExec.value"
            :sandbox-error="sandbox.actionError.value"
            @start-sandbox="onStartSandbox"
            @restart-sandbox="onRestartSandbox"
            @stop-sandbox="onStopSandbox"
            @exec-command="onExecSandbox"
            @clear-sandbox-logs="sandbox.clearLogs()"
          />
          <VersionsPane
            v-show="tab === 'versions'"
            :pid="pid"
            :versions="detail?.versions ?? []"
            :disabled="agui.runActive"
            @restored="onWorkspaceChanged"
          />
        </div>
      </section>
    </div>

    <ApiConfigModal :models="models" />
  </div>
</template>
