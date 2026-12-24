<script setup lang="ts">
import { computed, ref } from "vue";

import { ApiError, restoreVersion } from "../api";
import type { VersionRow } from "../types";

const props = defineProps<{ pid: string; versions: VersionRow[]; disabled: boolean }>();
const emit = defineEmits<{ restored: [] }>();

const SOURCE_META: Record<string, { label: string; cls: string }> = {
  generate: { label: "生成", cls: "bg-violet-100 text-violet-700 dark:bg-violet-900/50 dark:text-violet-300" },
  bugfix: { label: "修复", cls: "bg-red-100 text-red-700 dark:bg-red-900/50 dark:text-red-300" },
  edit: { label: "手动编辑", cls: "bg-sky-100 text-sky-700 dark:bg-sky-900/50 dark:text-sky-300" },
  restore: { label: "回滚", cls: "bg-amber-100 text-amber-700 dark:bg-amber-900/50 dark:text-amber-300" },
};

const busySeq = ref<number | null>(null);
const error = ref("");
const notice = ref("");

const newestFirst = computed(() => [...props.versions].reverse());

function meta(source: string) {
  return SOURCE_META[source] || { label: source, cls: "bg-neutral-100 text-neutral-600" };
}

function timeAgo(iso: string): string {
  const ms = Date.now() - new Date(iso + (iso.endsWith("Z") ? "" : "Z")).getTime();
  if (!Number.isFinite(ms)) return iso;
  const minutes = Math.floor(ms / 60000);
  if (minutes < 1) return "刚刚";
  if (minutes < 60) return `${minutes} 分钟前`;
  return `${Math.floor(minutes / 60)} 小时前`;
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
  <div class="h-full overflow-y-auto p-4">
    <div class="flex items-center justify-between mb-3">
      <h2 class="font-semibold text-sm">版本历史</h2>
      <span class="text-xs text-neutral-500">回滚会生成一个新版本，历史不会被覆盖</span>
    </div>

    <p v-if="error" class="text-sm text-red-500 mb-2">{{ error }}</p>
    <p v-if="notice" class="text-sm text-emerald-600 mb-2">{{ notice }}</p>

    <p v-if="versions.length === 0" class="text-sm text-neutral-500">还没有版本——完成一轮对话后自动生成首个快照。</p>

    <ol class="space-y-2">
      <li
        v-for="v in newestFirst"
        :key="v.seq"
        class="rounded-xl border bg-white dark:bg-neutral-900 p-3 flex items-start gap-3"
        :class="v.current ? 'border-violet-400 dark:border-violet-600' : 'border-neutral-200 dark:border-neutral-800'"
      >
        <div class="font-mono font-semibold text-sm w-10 shrink-0 text-violet-600 dark:text-violet-400">v{{ v.seq }}</div>
        <div class="min-w-0 flex-1">
          <div class="flex items-center gap-2 flex-wrap">
            <span class="text-[11px] font-medium px-2 py-0.5 rounded-full" :class="meta(v.source).cls">{{ meta(v.source).label }}</span>
            <span v-if="v.current" class="text-[11px] text-violet-600 dark:text-violet-400">● 当前生效</span>
            <span class="text-[11px] text-neutral-400">{{ timeAgo(v.created_at) }} · {{ v.files.length }} 个文件</span>
          </div>
          <p class="text-sm text-neutral-600 dark:text-neutral-400 mt-1 break-words line-clamp-2">{{ v.summary || "（无摘要）" }}</p>
        </div>
        <button
          v-if="!v.current"
          class="text-xs px-3 py-1.5 rounded-lg border border-neutral-200 dark:border-neutral-700 hover:border-violet-400 disabled:opacity-40 shrink-0"
          :disabled="disabled || busySeq !== null"
          @click="restore(v.seq)"
        >
          {{ busySeq === v.seq ? "回滚中…" : "回滚到此" }}
        </button>
      </li>
    </ol>
  </div>
</template>
