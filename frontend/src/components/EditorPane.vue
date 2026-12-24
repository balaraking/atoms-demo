<script setup lang="ts">
import { computed, ref, watch } from "vue";

import { ApiError, readProjectFile, writeProjectFile } from "../api";

const props = defineProps<{ pid: string; files: string[]; disabled: boolean }>();
const emit = defineEmits<{ saved: [] }>();

const selected = ref("");
const content = ref("");
const savedContent = ref("");
const loading = ref(false);
const saving = ref(false);
const error = ref("");
const notice = ref("");

const dirty = computed(() => content.value !== savedContent.value);

// 树形分组：顶层目录 + 文件
const tree = computed(() => {
  const dirs = new Map<string, string[]>();
  const rootFiles: string[] = [];
  for (const f of [...props.files].sort()) {
    const i = f.indexOf("/");
    if (i === -1) {
      rootFiles.push(f);
    } else {
      const dir = f.slice(0, i);
      if (!dirs.has(dir)) dirs.set(dir, []);
      dirs.get(dir)!.push(f);
    }
  }
  return { dirs: [...dirs.entries()], rootFiles };
});

async function open(path: string) {
  if (props.disabled && dirty.value) return;
  loading.value = true;
  error.value = "";
  try {
    const r = await readProjectFile(props.pid, path);
    selected.value = r.path;
    content.value = r.content;
    savedContent.value = r.content;
  } catch (e) {
    error.value = e instanceof ApiError ? `读取失败（${e.status}）` : "读取失败";
  } finally {
    loading.value = false;
  }
}

async function save() {
  if (!selected.value || !dirty.value || props.disabled || saving.value) return;
  saving.value = true;
  error.value = "";
  notice.value = "";
  try {
    const r = await writeProjectFile(props.pid, selected.value, content.value);
    savedContent.value = content.value;
    notice.value = `已保存为 v${r.seq}`;
    emit("saved");
  } catch (e) {
    error.value = e instanceof ApiError ? `保存失败（${e.status}）` : "保存失败";
  } finally {
    saving.value = false;
  }
}

// 智能体写了新文件后自动选中入口，方便直接查看
watch(
  () => props.files,
  (files) => {
    if (!selected.value && files.length > 0) {
      open(files.includes("index.html") ? "index.html" : files[0]);
    }
  },
  { immediate: true },
);
</script>

<template>
  <div class="h-full grid grid-cols-[200px_1fr] overflow-hidden">
    <aside class="border-r border-neutral-200 dark:border-neutral-800 overflow-y-auto py-2 text-sm">
      <p v-if="files.length === 0" class="px-3 text-neutral-500 text-xs">工作区为空</p>
      <template v-for="[dir, list] in tree.dirs" :key="dir">
        <div class="px-3 py-1 text-[11px] text-neutral-400 font-semibold uppercase tracking-wide">{{ dir }}/</div>
        <button
          v-for="f in list"
          :key="f"
          class="w-full text-left px-5 py-1 truncate font-mono text-xs"
          :class="selected === f ? 'bg-violet-50 dark:bg-violet-950/50 text-violet-700 dark:text-violet-300' : 'hover:bg-neutral-100 dark:hover:bg-neutral-800'"
          @click="open(f)"
        >
          {{ f.slice(dir.length + 1) }}
        </button>
      </template>
      <button
        v-for="f in tree.rootFiles"
        :key="f"
        class="w-full text-left px-3 py-1 truncate font-mono text-xs"
        :class="selected === f ? 'bg-violet-50 dark:bg-violet-950/50 text-violet-700 dark:text-violet-300' : 'hover:bg-neutral-100 dark:hover:bg-neutral-800'"
        @click="open(f)"
      >
        {{ f }}
      </button>
    </aside>

    <div class="flex flex-col min-w-0">
      <div class="flex items-center gap-3 px-3 py-2 border-b border-neutral-200 dark:border-neutral-800 text-xs">
        <span class="font-mono truncate">{{ selected || "选择左侧文件查看" }}</span>
        <span v-if="dirty" class="text-amber-600">● 未保存</span>
        <span v-if="error" class="text-red-500">{{ error }}</span>
        <span v-if="notice" class="text-emerald-600">{{ notice }}</span>
        <button
          class="ml-auto px-3 py-1 rounded-lg text-xs font-semibold bg-violet-600 text-white hover:bg-violet-500 disabled:opacity-40 disabled:cursor-not-allowed"
          :disabled="!dirty || disabled || saving"
          :title="disabled ? '智能体运行期间不可编辑' : '保存为新版本'"
          @click="save"
        >
          {{ saving ? "保存中…" : "保存" }}
        </button>
      </div>
      <textarea
        v-model="content"
        spellcheck="false"
        class="flex-1 w-full resize-none bg-transparent font-mono text-xs leading-5 p-3 focus:outline-none"
        :placeholder="loading ? '加载中…' : '选择一个文件开始编辑'"
        :disabled="disabled"
      ></textarea>
    </div>
  </div>
</template>
