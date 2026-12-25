<script setup lang="ts">
import { computed, ref } from "vue";

import {
  ApiError,
  getVersionDetail,
  readProjectFile,
  readVersionFile,
  restoreVersion,
} from "../api";
import type { VersionRow } from "../types";

const props = defineProps<{ pid: string; versions: VersionRow[]; disabled: boolean }>();
const emit = defineEmits<{ restored: [] }>();

const SOURCE_META: Record<string, { label: string; cls: string }> = {
  generate: { label: "生成", cls: "text-[#171717]" },
  bugfix: { label: "修复", cls: "text-[#B91C1C]" },
  edit: { label: "手动编辑", cls: "text-[#1D4ED8]" },
  restore: { label: "回滚", cls: "text-[#B45309]" },
  preset: { label: "预置", cls: "text-[#7C3AED]" },
};

const busySeq = ref<number | null>(null);
const error = ref("");
const notice = ref("");

const previewSeq = ref<number | null>(null);
const previewFiles = ref<string[]>([]);
const previewSummary = ref("");
const previewSelectedFile = ref("");
const previewContent = ref("");
const currentFileContent = ref<string | null>(null);
const previewMode = ref<"content" | "diff">("content");
const previewLoading = ref(false);
const previewError = ref("");

const newestFirst = computed(() => [...props.versions].reverse());

interface DiffLine {
  kind: "same" | "add" | "del";
  text: string;
}

const diffLines = computed<DiffLine[]>(() => {
  const before = previewContent.value.split("\n");
  const after = (currentFileContent.value ?? "").split("\n");
  if (currentFileContent.value === null) {
    return before.map((text) => ({ kind: "del", text }));
  }
  const n = before.length;
  const m = after.length;
  if (n + m > 800) {
    const out: DiffLine[] = [];
    const max = Math.max(n, m);
    for (let i = 0; i < max; i++) {
      if (before[i] === after[i]) {
        out.push({ kind: "same", text: before[i] ?? "" });
      } else {
        if (i < n) out.push({ kind: "del", text: before[i] });
        if (i < m) out.push({ kind: "add", text: after[i] });
      }
    }
    return out;
  }
  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = before[i] === after[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (before[i] === after[j]) {
      out.push({ kind: "same", text: before[i] });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      out.push({ kind: "del", text: before[i] });
      i++;
    } else {
      out.push({ kind: "add", text: after[j] });
      j++;
    }
  }
  while (i < n) out.push({ kind: "del", text: before[i++] });
  while (j < m) out.push({ kind: "add", text: after[j++] });
  return out;
});

function meta(source: string) {
  return SOURCE_META[source] || { label: source, cls: "text-[#52525B]" };
}

function timeAgo(iso: string): string {
  const ms = Date.now() - new Date(iso + (iso.endsWith("Z") ? "" : "Z")).getTime();
  if (!Number.isFinite(ms)) return iso;
  const minutes = Math.floor(ms / 60000);
  if (minutes < 1) return "刚刚";
  if (minutes < 60) return `${minutes} 分钟前`;
  return `${Math.floor(minutes / 60)} 小时前`;
}

async function openPreviewFile(seq: number, path: string) {
  previewSelectedFile.value = path;
  previewLoading.value = true;
  previewError.value = "";
  try {
    const snap = await readVersionFile(props.pid, seq, path);
    previewContent.value = snap.content;
    try {
      const cur = await readProjectFile(props.pid, path);
      currentFileContent.value = cur.content;
    } catch {
      currentFileContent.value = null;
    }
  } catch (e) {
    previewError.value = e instanceof ApiError ? `读取快照文件失败（${e.status}）` : "读取快照文件失败";
  } finally {
    previewLoading.value = false;
  }
}

async function openPreview(v: VersionRow) {
  previewSeq.value = v.seq;
  previewSummary.value = v.summary || "（无摘要）";
  previewFiles.value = v.files;
  previewSelectedFile.value = "";
  previewContent.value = "";
  currentFileContent.value = null;
  previewMode.value = "content";
  previewError.value = "";
  previewLoading.value = true;
  try {
    const detail = await getVersionDetail(props.pid, v.seq);
    previewFiles.value = detail.files;
    if (detail.files.length > 0) {
      const initial = detail.files.includes("index.html") ? "index.html" : detail.files[0];
      await openPreviewFile(v.seq, initial);
    } else {
      previewLoading.value = false;
    }
  } catch (e) {
    previewError.value = e instanceof ApiError ? `加载快照失败（${e.status}）` : "加载快照失败";
    previewLoading.value = false;
  }
}

function closePreview() {
  previewSeq.value = null;
  previewError.value = "";
}

async function restore(seq: number) {
  if (props.disabled || busySeq.value !== null) return;
  busySeq.value = seq;
  error.value = "";
  notice.value = "";
  try {
    const r = await restoreVersion(props.pid, seq);
    notice.value = `${r.summary}（已保存为 v${r.seq}）`;
    emit("restored");
  } catch (e) {
    error.value = e instanceof ApiError ? `回滚失败（${e.status}）` : "回滚失败";
  } finally {
    busySeq.value = null;
  }
}
</script>

<template>
  <div class="h-full overflow-y-auto p-4 bg-[#FAFAFA]">
    <div class="flex items-center justify-between mb-3">
      <h2 class="font-semibold text-[14px] text-[#171717]">版本历史</h2>
      <span class="text-[12px] text-[#71717A]">回滚会生成一个新版本，历史不会被覆盖</span>
    </div>

    <p v-if="error" class="text-[13px] text-[#DC2626] mb-2">{{ error }}</p>
    <p v-if="notice" class="text-[13px] text-[#15803D] mb-2">{{ notice }}</p>

    <p v-if="versions.length === 0" class="text-[13px] text-[#71717A]">
      还没有版本——完成一轮对话后自动生成首个快照。
    </p>

    <ol class="space-y-2.5">
      <li
        v-for="v in newestFirst"
        :key="v.seq"
        class="rounded-2xl border bg-white p-3.5 flex items-start gap-3"
        :class="v.current ? 'border-[#171717]' : 'border-[#ECECEF]'"
      >
        <div class="font-mono font-semibold text-[13px] w-10 shrink-0 text-[#171717] tabular-nums">v{{ v.seq }}</div>
        <div class="min-w-0 flex-1">
          <div class="flex items-center gap-2 flex-wrap text-[12px]">
            <span class="font-medium" :class="meta(v.source).cls">{{ meta(v.source).label }}</span>
            <template v-if="v.current">
              <span class="text-[#D4D4D8]" aria-hidden="true">·</span>
              <span class="text-[#15803D] font-medium">当前生效</span>
            </template>
            <span class="text-[#D4D4D8]" aria-hidden="true">·</span>
            <span class="text-[#71717A] tabular-nums">{{ timeAgo(v.created_at) }} · {{ v.files.length }} 个文件</span>
          </div>
          <p class="text-[13px] text-[#52525B] mt-1 break-words line-clamp-2">{{ v.summary || "（无摘要）" }}</p>
        </div>
        <div class="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            class="text-[12px] font-medium px-3 py-1.5 rounded-lg border border-[#E6E6EA] bg-white hover:border-[#171717] text-[#27272A] transition"
            @click="openPreview(v)"
          >
            预览
          </button>
          <button
            v-if="!v.current"
            type="button"
            class="text-[12px] font-medium px-3 py-1.5 rounded-lg border border-[#E6E6EA] bg-white hover:border-[#171717] text-[#27272A] disabled:opacity-40 transition"
            :disabled="disabled || busySeq !== null"
            @click="restore(v.seq)"
          >
            {{ busySeq === v.seq ? "回滚中…" : "回滚到此" }}
          </button>
        </div>
      </li>
    </ol>

    <!-- Read-Only Version Preview & Diff Modal -->
    <Teleport to="body">
      <div
        v-if="previewSeq !== null"
        class="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-[2px] p-4"
        role="dialog"
        aria-modal="true"
        aria-labelledby="version-preview-title"
        @click.self="closePreview"
        @keydown.esc="closePreview"
      >
        <div class="w-full max-w-[960px] h-[78vh] rounded-[20px] bg-white border border-[#E6E6EA] shadow-[0_24px_64px_rgba(0,0,0,0.16)] flex flex-col overflow-hidden">
          <div class="px-5 py-3.5 border-b border-[#EFEFF2] flex items-center justify-between gap-3 shrink-0">
            <div class="min-w-0">
              <h3 id="version-preview-title" class="text-[15px] font-semibold text-[#171717]">
                版本 v{{ previewSeq }} 只读预览
              </h3>
              <p class="text-[12px] text-[#71717A] truncate mt-0.5">{{ previewSummary }}</p>
            </div>
            <div class="flex items-center gap-2 shrink-0">
              <div class="inline-flex rounded-lg bg-[#F4F4F5] p-0.5 text-[12px]">
                <button
                  type="button"
                  class="px-2.5 py-1 rounded-md transition"
                  :class="previewMode === 'content' ? 'bg-white text-[#171717] font-medium shadow-xs' : 'text-[#71717A]'"
                  @click="previewMode = 'content'"
                >
                  快照内容
                </button>
                <button
                  type="button"
                  class="px-2.5 py-1 rounded-md transition"
                  :class="previewMode === 'diff' ? 'bg-white text-[#171717] font-medium shadow-xs' : 'text-[#71717A]'"
                  @click="previewMode = 'diff'"
                >
                  与当前对比
                </button>
              </div>
              <button
                type="button"
                aria-label="关闭版本预览"
                class="h-8 w-8 rounded-lg flex items-center justify-center text-[#71717A] hover:text-[#171717] hover:bg-[#F4F4F5]"
                @click="closePreview"
              >
                <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                  <path stroke-linecap="round" stroke-linejoin="round" d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </div>
          </div>

          <div class="flex-1 min-h-0 flex overflow-hidden">
            <aside class="w-[220px] shrink-0 border-r border-[#EFEFF2] bg-[#FAFAFB] overflow-y-auto p-2 space-y-0.5">
              <button
                v-for="f in previewFiles"
                :key="f"
                type="button"
                class="w-full text-left px-2.5 py-1.5 rounded-lg text-[12px] font-mono truncate transition"
                :class="previewSelectedFile === f ? 'bg-[#DCE6FF] text-[#1D4ED8] font-medium' : 'text-[#3F3F46] hover:bg-[#EFEFF2]'"
                @click="openPreviewFile(previewSeq, f)"
              >
                {{ f }}
              </button>
              <p v-if="previewFiles.length === 0" class="px-2 py-4 text-[12px] text-[#8E8E93] text-center">
                空快照
              </p>
            </aside>

            <div class="flex-1 min-w-0 overflow-auto bg-white p-4 font-mono text-[12px] leading-[20px]">
              <p v-if="previewLoading" class="font-sans text-[13px] text-[#71717A]">加载中…</p>
              <p v-else-if="previewError" class="font-sans text-[13px] text-[#DC2626]">{{ previewError }}</p>
              <template v-else-if="previewMode === 'content'">
                <pre class="whitespace-pre text-[#171717]">{{ previewContent }}</pre>
              </template>
              <template v-else>
                <div class="font-sans text-[11.5px] text-[#71717A] mb-2">
                  红底表示 v{{ previewSeq }} 独有/被移除，绿底表示当前工作区新增。
                  <span v-if="currentFileContent === null" class="text-[#B91C1C]">（当前工作区已无此文件）</span>
                </div>
                <div
                  v-for="(line, idx) in diffLines"
                  :key="idx"
                  class="px-2 whitespace-pre"
                  :class="
                    line.kind === 'del'
                      ? 'bg-[#FEF2F2] text-[#B91C1C]'
                      : line.kind === 'add'
                        ? 'bg-[#ECFDF5] text-[#15803D]'
                        : 'text-[#52525B]'
                  "
                >
                  <span class="inline-block w-4 select-none opacity-60">{{ line.kind === 'del' ? '-' : line.kind === 'add' ? '+' : ' ' }}</span>{{ line.text }}
                </div>
              </template>
            </div>
          </div>
        </div>
      </div>
    </Teleport>
  </div>
</template>
