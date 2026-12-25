<script setup lang="ts">
import { computed, ref, watch } from "vue";

import { ApiError, readProjectFile, writeProjectFile } from "../api";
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
  () => props.files,
  (files) => {
    if (!selected.value && files.length > 0) {
      void open(files.includes("index.html") ? "index.html" : files[0]);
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
    <!-- Left File Explorer Sidebar (matches image_0b17abc3.png) -->
    <aside
      v-if="!treeCollapsed"
      class="w-[228px] shrink-0 border-r border-[#EBEBEF] bg-white flex flex-col overflow-hidden"
      aria-label="项目文件树"
    >
      <!-- Sidebar Search Bar -->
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
      </div>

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
            <button
              v-for="f in list"
              :key="f"
              type="button"
              class="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-left text-[13px] transition"
              :class="
                selected === f
                  ? 'bg-[#DCE6FF] text-[#1D4ED8] font-medium'
                  : 'text-[#27272A] hover:bg-[#F4F4F5]'
              "
              @click="open(f)"
            >
              <span class="w-4 text-center font-mono text-[10px] font-semibold shrink-0" :class="fileBadge(f).cls">
                {{ fileBadge(f).text }}
              </span>
              <span class="truncate">{{ f.slice(dir.length + 1) }}</span>
            </button>
          </div>
        </template>

        <button
          v-for="f in tree.rootFiles"
          :key="f"
          type="button"
          class="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-left text-[13px] transition"
          :class="
            selected === f
              ? 'bg-[#DCE6FF] text-[#1D4ED8] font-medium'
              : 'text-[#27272A] hover:bg-[#F4F4F5]'
          "
          @click="open(f)"
        >
          <span class="w-4 text-center font-mono text-[10px] font-semibold shrink-0" :class="fileBadge(f).cls">
            {{ fileBadge(f).text }}
          </span>
          <span class="truncate">{{ f }}</span>
        </button>
      </div>

      <!-- Bottom Export Button (exact match to "导出项目" in reference) -->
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
          <span v-if="error" class="text-[11px] text-[#DC2626]">{{ error }}</span>
          <span v-if="notice" class="text-[11px] text-[#15803D]">{{ notice }}</span>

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

      <!-- Line-Numbered Code Canvas -->
      <div class="flex-1 flex overflow-auto bg-white">
        <div
          v-if="selected"
          class="py-3.5 pl-3 pr-3 text-right font-mono text-[12px] leading-[22px] text-[#A1A1AA] select-none tabular-nums border-r border-[#F4F4F6] bg-white shrink-0"
          aria-hidden="true"
        >
          <div v-for="n in lineCount" :key="n">{{ n }}</div>
        </div>

        <textarea
          v-model="content"
          spellcheck="false"
          aria-label="代码编辑器"
          class="flex-1 w-full min-h-full resize-none bg-white text-[#171717] font-mono text-[12.5px] leading-[22px] p-3.5 focus:outline-none"
          :placeholder="loading ? '加载中…' : '在左侧选择一个文件开始查看或编辑'"
          :disabled="disabled || !selected"
        ></textarea>
      </div>
    </div>
  </div>
</template>
