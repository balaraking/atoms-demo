<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";

import {
  ApiError,
  deleteProjectFile,
  readProjectFile,
  renameProjectFile,
  writeProjectFile,
} from "../api";
import { normalizeWorkspacePath, useAguiStore } from "../stores/agui";

const props = defineProps<{ pid: string; files: string[]; disabled: boolean }>();
const emit = defineEmits<{ saved: [] }>();
const agui = useAguiStore();

const selected = ref("");
const openTabs = ref<string[]>([]);
const content = ref("");
const savedContent = ref("");
const loading = ref(false);
const saving = ref(false);
const error = ref("");
const notice = ref("");
const search = ref("");
const treeCollapsed = ref(false);
const collapsedDirs = ref<Record<string, boolean>>({});
const copied = ref(false);

const createOpen = ref(false);
const newFilePath = ref("");
const createInputEl = ref<HTMLInputElement | null>(null);

const renameTarget = ref<string | null>(null);
const renameValue = ref("");
const renameInputEl = ref<HTMLInputElement | null>(null);

const deleteConfirmPath = ref<string | null>(null);

const gutterEl = ref<HTMLElement | null>(null);
const editorEl = ref<HTMLTextAreaElement | null>(null);

const dirty = computed(() => content.value !== savedContent.value);

const filteredFiles = computed(() => {
  const q = search.value.trim().toLowerCase();
  if (!q) return [...props.files].sort();
  return props.files.filter((f) => f.toLowerCase().includes(q)).sort();
});

const tree = computed(() => {
  const dirs = new Map<string, string[]>();
  const rootFiles: string[] = [];
  for (const f of filteredFiles.value) {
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

const lineCount = computed(() => Math.max(1, content.value.split("\n").length));

function syncGutterScroll() {
  if (gutterEl.value && editorEl.value) {
    gutterEl.value.scrollTop = editorEl.value.scrollTop;
  }
}

function fileBadge(path: string): { text: string; cls: string } {
  const lower = path.toLowerCase();
  if (lower.endsWith(".html") || lower.endsWith(".htm")) return { text: "H", cls: "text-[#D97706]" };
  if (lower.endsWith(".css")) return { text: "#", cls: "text-[#2563EB]" };
  if (lower.endsWith(".ts") || lower.endsWith(".tsx")) return { text: "TS", cls: "text-[#2563EB]" };
  if (lower.endsWith(".js") || lower.endsWith(".jsx")) return { text: "JS", cls: "text-[#CA8A04]" };
  if (lower.endsWith(".json")) return { text: "{}", cls: "text-[#52525B]" };
  if (lower.endsWith(".md")) return { text: "M", cls: "text-[#52525B]" };
  return { text: "·", cls: "text-[#71717A]" };
}

function baseName(path: string): string {
  const idx = path.lastIndexOf("/");
  return idx === -1 ? path : path.slice(idx + 1);
}

function toggleDir(dir: string) {
  collapsedDirs.value[dir] = !collapsedDirs.value[dir];
}

function resetSelection() {
  selected.value = "";
  openTabs.value = [];
  content.value = "";
  savedContent.value = "";
  error.value = "";
  notice.value = "";
  createOpen.value = false;
  renameTarget.value = null;
  deleteConfirmPath.value = null;
}

async function open(path: string) {
  if (props.disabled && dirty.value) return;
  loading.value = true;
  error.value = "";
  notice.value = "";
  try {
    const r = await readProjectFile(props.pid, path);
    selected.value = r.path;
    if (!openTabs.value.includes(r.path)) {
      openTabs.value.push(r.path);
    }
    content.value = r.content;
    savedContent.value = r.content;
    await nextTick();
    if (editorEl.value) editorEl.value.scrollTop = 0;
    if (gutterEl.value) gutterEl.value.scrollTop = 0;
  } catch (e) {
    error.value = e instanceof ApiError ? `读取失败（${e.status}）` : "读取失败";
  } finally {
    loading.value = false;
  }
}

function closeTab(path: string) {
  openTabs.value = openTabs.value.filter((t) => t !== path);
  if (selected.value === path) {
    const next = openTabs.value[openTabs.value.length - 1];
    if (next) {
      void open(next);
    } else {
      selected.value = "";
      content.value = "";
      savedContent.value = "";
    }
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

function openCreateBar() {
  if (props.disabled) return;
  createOpen.value = true;
  newFilePath.value = "";
  renameTarget.value = null;
  deleteConfirmPath.value = null;
  error.value = "";
  void nextTick(() => createInputEl.value?.focus());
}

async function submitCreateFile() {
  const path = newFilePath.value.trim().replace(/^\/+/, "");
  if (!path || props.disabled || saving.value) return;
  if (path.includes("..") || path.split("/").some((seg) => seg.startsWith("."))) {
    error.value = "文件路径不能包含 .. 或隐藏目录";
    return;
  }
  saving.value = true;
  error.value = "";
  notice.value = "";
  try {
    const r = await writeProjectFile(props.pid, path, "");
    createOpen.value = false;
    newFilePath.value = "";
    selected.value = r.path;
    if (!openTabs.value.includes(r.path)) openTabs.value.push(r.path);
    content.value = "";
    savedContent.value = "";
    notice.value = `已新建 ${r.path}（v${r.seq}）`;
    emit("saved");
  } catch (e) {
    error.value = e instanceof ApiError ? `新建失败（${e.status}）` : "新建失败";
  } finally {
    saving.value = false;
  }
}

function startRename(path: string) {
  if (props.disabled) return;
  renameTarget.value = path;
  renameValue.value = path;
  createOpen.value = false;
  deleteConfirmPath.value = null;
  error.value = "";
  void nextTick(() => renameInputEl.value?.focus());
}

async function submitRename() {
  const oldPath = renameTarget.value;
  const nextPath = renameValue.value.trim().replace(/^\/+/, "");
  if (!oldPath || !nextPath || props.disabled || saving.value) return;
  if (nextPath === oldPath) {
    renameTarget.value = null;
    return;
  }
  saving.value = true;
  error.value = "";
  notice.value = "";
  try {
    const r = await renameProjectFile(props.pid, oldPath, nextPath);
    openTabs.value = openTabs.value.map((t) => (t === oldPath ? r.new_path : t));
    if (selected.value === oldPath) selected.value = r.new_path;
    renameTarget.value = null;
    notice.value = `已重命名为 ${r.new_path}（v${r.seq}）`;
    emit("saved");
  } catch (e) {
    error.value = e instanceof ApiError ? `重命名失败（${e.status}）` : "重命名失败";
  } finally {
    saving.value = false;
  }
}

async function confirmDelete(path: string) {
  if (props.disabled || saving.value) return;
  saving.value = true;
  error.value = "";
  notice.value = "";
  try {
    const r = await deleteProjectFile(props.pid, path);
    deleteConfirmPath.value = null;
    closeTab(path);
    notice.value = `已删除 ${path}（v${r.seq}）`;
    emit("saved");
  } catch (e) {
    error.value = e instanceof ApiError ? `删除失败（${e.status}）` : "删除失败";
  } finally {
    saving.value = false;
  }
}

async function copyCode() {
  if (!content.value) return;
  try {
    await navigator.clipboard.writeText(content.value);
    copied.value = true;
    setTimeout(() => {
      copied.value = false;
    }, 1500);
  } catch {
    /* ignore */
  }
}

watch(
  () => props.pid,
  () => {
    resetSelection();
  },
);

watch(
  () => props.files,
  (files) => {
    if (!selected.value && files.length > 0) {
      void open(files.includes("index.html") ? "index.html" : files[0]);
    } else if (selected.value && !files.includes(selected.value)) {
      closeTab(selected.value);
    }
  },
  { immediate: true },
);

watch(
  () => agui.filesRevision,
  () => {
    if (!selected.value || dirty.value) return;
    const changed = agui.filesChanged
      .map((p) => normalizeWorkspacePath(p))
      .filter((p): p is string => Boolean(p));
    if (changed.includes(selected.value) || (!content.value && props.files.includes(selected.value))) {
      void open(selected.value);
    }
  },
);
</script>

<template>
  <div class="h-full flex overflow-hidden bg-white">
    <!-- Left File Explorer Sidebar -->
    <aside
      v-if="!treeCollapsed"
      class="w-[240px] shrink-0 border-r border-[#EBEBEF] bg-white flex flex-col overflow-hidden"
      aria-label="项目文件树"
    >
      <!-- Sidebar Search + New File Bar -->
      <div class="flex items-center gap-1.5 px-2.5 py-2 border-b border-[#F1F1F4]">
        <button
          type="button"
          aria-label="收起文件树"
          title="收起文件树"
          class="h-7 w-7 rounded-lg flex items-center justify-center text-[#71717A] hover:text-[#171717] hover:bg-[#F4F4F5] transition shrink-0"
          @click="treeCollapsed = true"
        >
          <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75">
            <rect x="3" y="4" width="18" height="16" rx="2.5" />
            <path d="M9 4v16" />
          </svg>
        </button>

        <input
          v-model="search"
          type="text"
          aria-label="搜索文件"
          placeholder="搜索"
          class="flex-1 min-w-0 h-7 rounded-lg bg-[#F4F4F5] px-2.5 text-[12px] text-[#171717] placeholder:text-[#8E8E93] focus:bg-white focus:ring-1 focus:ring-[#CFCFD8] focus:outline-none transition"
        />

        <button
          type="button"
          aria-label="新建文件"
          title="新建文件"
          class="h-7 w-7 rounded-lg flex items-center justify-center text-[#71717A] hover:text-[#171717] hover:bg-[#F4F4F5] disabled:opacity-40 transition shrink-0"
          :disabled="disabled"
          @click="openCreateBar"
        >
          <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9">
            <path stroke-linecap="round" stroke-linejoin="round" d="M12 5v14M5 12h14" />
          </svg>
        </button>
      </div>

      <!-- Inline Create File Input -->
      <form
        v-if="createOpen"
        class="px-2.5 py-2 border-b border-[#F1F1F4] bg-[#FAFAFB] space-y-1.5"
        @submit.prevent="submitCreateFile"
      >
        <input
          ref="createInputEl"
          v-model="newFilePath"
          type="text"
          aria-label="新文件路径"
          placeholder="如 src/helper.js"
          class="w-full h-7 rounded-lg border border-[#CFCFD8] bg-white px-2 text-[12px] font-mono text-[#171717] focus:border-[#171717] focus:outline-none"
          @keydown.esc="createOpen = false"
        />
        <div class="flex justify-end gap-1.5">
          <button
            type="button"
            class="px-2 py-0.5 rounded text-[11px] text-[#71717A] hover:bg-[#EFEFF2]"
            @click="createOpen = false"
          >
            取消
          </button>
          <button
            type="submit"
            class="px-2.5 py-0.5 rounded bg-[#171717] text-white text-[11px] font-medium disabled:opacity-40"
            :disabled="!newFilePath.trim() || saving"
          >
            创建
          </button>
        </div>
      </form>

      <!-- File Tree List -->
      <div class="flex-1 overflow-y-auto px-2 py-2 space-y-0.5 text-[13px]">
        <p v-if="files.length === 0" class="px-2.5 py-4 text-[#8E8E93] text-[12px] text-center">
          工作区暂无文件
        </p>
        <p v-else-if="filteredFiles.length === 0" class="px-2.5 py-4 text-[#8E8E93] text-[12px] text-center">
          未找到匹配文件
        </p>

        <template v-for="[dir, list] in tree.dirs" :key="dir">
          <button
            type="button"
            class="w-full flex items-center gap-1.5 px-2 py-1.5 rounded-lg text-[13px] text-[#3F3F46] hover:bg-[#F4F4F5] transition text-left"
            @click="toggleDir(dir)"
          >
            <svg
              class="w-3.5 h-3.5 text-[#8E8E93] transition-transform shrink-0"
              :class="collapsedDirs[dir] ? '-rotate-90' : ''"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
            >
              <path stroke-linecap="round" stroke-linejoin="round" d="M6 9l6 6 6-6" />
            </svg>
            <span class="truncate font-medium">{{ dir }}</span>
          </button>

          <div v-if="!collapsedDirs[dir]" class="pl-4 space-y-0.5">
            <div v-for="f in list" :key="f" class="group relative">
              <form
                v-if="renameTarget === f"
                class="flex items-center gap-1 px-1 py-1"
                @submit.prevent="submitRename"
              >
                <input
                  ref="renameInputEl"
                  v-model="renameValue"
                  type="text"
                  aria-label="重命名文件路径"
                  class="flex-1 min-w-0 h-6 rounded border border-[#171717] bg-white px-1.5 text-[12px] font-mono focus:outline-none"
                  @keydown.esc="renameTarget = null"
                />
                <button type="submit" class="px-1.5 h-6 rounded bg-[#171717] text-white text-[10px]">
                  存
                </button>
              </form>
              <div
                v-else
                class="flex items-center gap-1 rounded-lg pr-1 transition"
                :class="
                  selected === f
                    ? 'bg-[#DCE6FF] text-[#1D4ED8] font-medium'
                    : 'text-[#27272A] hover:bg-[#F4F4F5]'
                "
              >
                <button
                  type="button"
                  class="flex-1 min-w-0 flex items-center gap-2 px-2 py-1.5 text-left text-[13px]"
                  @click="open(f)"
                >
                  <span class="w-4 text-center font-mono text-[10px] font-semibold shrink-0" :class="fileBadge(f).cls">
                    {{ fileBadge(f).text }}
                  </span>
                  <span class="truncate">{{ f.slice(dir.length + 1) }}</span>
                </button>
                <div v-if="!disabled" class="hidden group-hover:flex items-center gap-0.5 shrink-0">
                  <button
                    type="button"
                    :aria-label="`重命名 ${f}`"
                    title="重命名"
                    class="h-5 w-5 rounded flex items-center justify-center text-[#71717A] hover:text-[#171717] hover:bg-white/70"
                    @click.stop="startRename(f)"
                  >
                    <svg class="w-3 h-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                      <path stroke-linecap="round" stroke-linejoin="round" d="M16.86 3.49a2.1 2.1 0 012.97 2.97L7.5 18.8 3 20l1.2-4.5L16.86 3.49z" />
                    </svg>
                  </button>
                  <button
                    type="button"
                    :aria-label="`删除 ${f}`"
                    title="删除"
                    class="h-5 w-5 rounded flex items-center justify-center text-[#71717A] hover:text-[#DC2626] hover:bg-white/70"
                    @click.stop="deleteConfirmPath = f"
                  >
                    <svg class="w-3 h-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                      <path stroke-linecap="round" stroke-linejoin="round" d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 002 2h6a2 2 0 002-2l1-12" />
                    </svg>
                  </button>
                </div>
              </div>
              <div
                v-if="deleteConfirmPath === f"
                class="mt-1 mb-1 px-2 py-1.5 rounded-lg bg-[#FEF2F2] border border-[#FECACA] flex items-center justify-between gap-2 text-[11px]"
              >
                <span class="text-[#B91C1C] truncate">确认删除？</span>
                <div class="flex items-center gap-1 shrink-0">
                  <button type="button" class="px-1.5 py-0.5 text-[#52525B]" @click="deleteConfirmPath = null">取消</button>
                  <button type="button" class="px-1.5 py-0.5 rounded bg-[#DC2626] text-white" @click="confirmDelete(f)">删除</button>
                </div>
              </div>
            </div>
          </div>
        </template>

        <div v-for="f in tree.rootFiles" :key="f" class="group relative">
          <form
            v-if="renameTarget === f"
            class="flex items-center gap-1 px-1 py-1"
            @submit.prevent="submitRename"
          >
            <input
              ref="renameInputEl"
              v-model="renameValue"
              type="text"
              aria-label="重命名文件路径"
              class="flex-1 min-w-0 h-6 rounded border border-[#171717] bg-white px-1.5 text-[12px] font-mono focus:outline-none"
              @keydown.esc="renameTarget = null"
            />
            <button type="submit" class="px-1.5 h-6 rounded bg-[#171717] text-white text-[10px]">
              存
            </button>
          </form>
          <div
            v-else
            class="flex items-center gap-1 rounded-lg pr-1 transition"
            :class="
              selected === f
                ? 'bg-[#DCE6FF] text-[#1D4ED8] font-medium'
                : 'text-[#27272A] hover:bg-[#F4F4F5]'
            "
          >
            <button
              type="button"
              class="flex-1 min-w-0 flex items-center gap-2 px-2.5 py-1.5 text-left text-[13px]"
              @click="open(f)"
            >
              <span class="w-4 text-center font-mono text-[10px] font-semibold shrink-0" :class="fileBadge(f).cls">
                {{ fileBadge(f).text }}
              </span>
              <span class="truncate">{{ f }}</span>
            </button>
            <div v-if="!disabled" class="hidden group-hover:flex items-center gap-0.5 shrink-0">
              <button
                type="button"
                :aria-label="`重命名 ${f}`"
                title="重命名"
                class="h-5 w-5 rounded flex items-center justify-center text-[#71717A] hover:text-[#171717] hover:bg-white/70"
                @click.stop="startRename(f)"
              >
                <svg class="w-3 h-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                  <path stroke-linecap="round" stroke-linejoin="round" d="M16.86 3.49a2.1 2.1 0 012.97 2.97L7.5 18.8 3 20l1.2-4.5L16.86 3.49z" />
                </svg>
              </button>
              <button
                type="button"
                :aria-label="`删除 ${f}`"
                title="删除"
                class="h-5 w-5 rounded flex items-center justify-center text-[#71717A] hover:text-[#DC2626] hover:bg-white/70"
                @click.stop="deleteConfirmPath = f"
              >
                <svg class="w-3 h-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                  <path stroke-linecap="round" stroke-linejoin="round" d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 002 2h6a2 2 0 002-2l1-12" />
                </svg>
              </button>
            </div>
          </div>
          <div
            v-if="deleteConfirmPath === f"
            class="mt-1 mb-1 px-2 py-1.5 rounded-lg bg-[#FEF2F2] border border-[#FECACA] flex items-center justify-between gap-2 text-[11px]"
          >
            <span class="text-[#B91C1C] truncate">确认删除？</span>
            <div class="flex items-center gap-1 shrink-0">
              <button type="button" class="px-1.5 py-0.5 text-[#52525B]" @click="deleteConfirmPath = null">取消</button>
              <button type="button" class="px-1.5 py-0.5 rounded bg-[#DC2626] text-white" @click="confirmDelete(f)">删除</button>
            </div>
          </div>
        </div>
      </div>

      <!-- Bottom Export Button -->
      <div class="p-2.5 border-t border-[#F1F1F4]">
        <a
          :href="`/api/projects/${pid}/export`"
          class="w-full h-9 rounded-xl border border-[#E6E6EA] bg-white hover:bg-[#FAFAFA] hover:border-[#CFCFD8] text-[13px] font-medium text-[#171717] inline-flex items-center justify-center gap-2 transition"
        >
          <svg class="w-4 h-4 text-[#52525B]" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
            <path stroke-linecap="round" stroke-linejoin="round" d="M12 4v11m0 0l-4-4m4 4l4-4M4 17v2a1 1 0 001 1h14a1 1 0 001-1v-2" />
          </svg>
          <span>导出项目</span>
        </a>
      </div>
    </aside>

    <!-- Right Code Tabs + Line-Numbered Editor -->
    <div class="flex-1 flex flex-col min-w-0 bg-white">
      <!-- Editor Tab Header -->
      <div class="h-10 flex items-center justify-between gap-2 border-b border-[#EBEBEF] bg-[#FAFAFB] px-2 shrink-0">
        <div class="flex items-center gap-1 min-w-0 overflow-x-auto">
          <button
            v-if="treeCollapsed"
            type="button"
            aria-label="展开文件树"
            title="展开文件树"
            class="h-7 w-7 rounded-lg flex items-center justify-center text-[#71717A] hover:text-[#171717] hover:bg-[#EFEFF2] transition shrink-0"
            @click="treeCollapsed = false"
          >
            <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75">
              <rect x="3" y="4" width="18" height="16" rx="2.5" />
              <path d="M9 4v16" />
            </svg>
          </button>

          <div
            v-for="tabPath in openTabs"
            :key="tabPath"
            class="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg text-[12px] transition shrink-0"
            :class="
              selected === tabPath
                ? 'bg-white text-[#171717] font-medium border border-[#E6E6EA] shadow-[0_1px_2px_rgba(0,0,0,0.02)]'
                : 'text-[#71717A] hover:text-[#171717] hover:bg-[#F1F1F4]'
            "
          >
            <button type="button" class="inline-flex items-center gap-1.5" @click="open(tabPath)">
              <span class="font-mono text-[10px] font-semibold" :class="fileBadge(tabPath).cls">
                {{ fileBadge(tabPath).text }}
              </span>
              <span>{{ baseName(tabPath) }}</span>
            </button>
            <button
              type="button"
              :aria-label="`关闭标签 ${baseName(tabPath)}`"
              class="ml-0.5 text-[#A1A1AA] hover:text-[#171717]"
              @click.stop="closeTab(tabPath)"
            >
              ×
            </button>
          </div>

          <span v-if="openTabs.length === 0" class="px-2 text-[12px] text-[#8E8E93]">
            选择左侧文件查看或编辑代码
          </span>
        </div>

        <!-- Right Editor Actions -->
        <div class="flex items-center gap-2 shrink-0">
          <span v-if="dirty" class="text-[11px] text-[#B45309] font-medium">未保存</span>
          <span v-if="error" class="text-[11px] text-[#DC2626] max-w-[200px] truncate">{{ error }}</span>
          <span v-if="notice" class="text-[11px] text-[#15803D] max-w-[200px] truncate">{{ notice }}</span>

          <button
            v-if="selected"
            type="button"
            aria-label="复制当前文件内容"
            title="复制代码"
            class="h-7 px-2 rounded-lg text-[12px] text-[#52525B] hover:text-[#171717] hover:bg-[#EFEFF2] transition whitespace-nowrap"
            @click="copyCode"
          >
            {{ copied ? "已复制" : "复制" }}
          </button>

          <button
            type="button"
            class="h-7 px-3 rounded-lg text-[12px] font-medium transition whitespace-nowrap"
            :class="
              dirty && !disabled && !saving
                ? 'bg-[#171717] text-white hover:bg-[#27272A]'
                : 'border border-[#E6E6EA] bg-white text-[#A1A1AA] cursor-not-allowed'
            "
            :disabled="!dirty || disabled || saving"
            :title="disabled ? '智能体运行期间不可编辑' : '保存为新版本'"
            @click="save"
          >
            {{ saving ? "保存中…" : "保存" }}
          </button>
        </div>
      </div>

      <!-- Line-Numbered Code Canvas (non-wrapping with synced gutter scroll) -->
      <div class="flex-1 min-h-0 flex overflow-hidden bg-white">
        <div
          v-if="selected"
          ref="gutterEl"
          class="py-3.5 pl-3 pr-3 text-right font-mono text-[12px] leading-[22px] text-[#A1A1AA] select-none tabular-nums border-r border-[#F4F4F6] bg-white shrink-0 overflow-hidden"
          aria-hidden="true"
        >
          <div v-for="n in lineCount" :key="n" class="h-[22px]">{{ n }}</div>
        </div>

        <textarea
          ref="editorEl"
          v-model="content"
          wrap="off"
          spellcheck="false"
          aria-label="代码编辑器"
          class="flex-1 min-w-0 min-h-0 h-full resize-none bg-white text-[#171717] font-mono text-[12.5px] leading-[22px] p-3.5 whitespace-pre overflow-auto focus:outline-none"
          :placeholder="loading ? '加载中…' : '在左侧选择一个文件开始查看或编辑'"
          :disabled="disabled || !selected"
          @scroll="syncGutterScroll"
        ></textarea>
      </div>
    </div>
  </div>
</template>
