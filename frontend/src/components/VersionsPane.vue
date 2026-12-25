<script setup lang="ts">
import { computed, ref } from "vue";

import { ApiError, restoreVersion } from "../api";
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

const newestFirst = computed(() => [...props.versions].reverse());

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
        <button
          v-if="!v.current"
          type="button"
          class="text-[12px] font-medium px-3 py-1.5 rounded-lg border border-[#E6E6EA] bg-white hover:border-[#171717] text-[#27272A] disabled:opacity-40 shrink-0 transition"
          :disabled="disabled || busySeq !== null"
          @click="restore(v.seq)"
        >
          {{ busySeq === v.seq ? "回滚中…" : "回滚到此" }}
        </button>
      </li>
    </ol>
  </div>
</template>
