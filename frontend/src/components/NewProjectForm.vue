<script setup lang="ts">
import { onMounted, ref } from "vue";
import { useRouter } from "vue-router";

import { ApiError, createProject, listModels } from "../api";
import { readByok } from "../byok";
import { usePendingStore } from "../stores/pending";
import { useProjectTitlesStore } from "../stores/projectTitles";
import { useWorkspaceStore } from "../stores/workspace";

const emit = defineEmits<{ created: [] }>();

const router = useRouter();
const pending = usePendingStore();
const projectTitles = useProjectTitlesStore();
const workspace = useWorkspaceStore();

const name = ref("");
const mode = ref<"engineer" | "team">("engineer");
const model = ref("");
const models = ref<string[]>([]);
const firstMessage = ref("");
const submitting = ref(false);
const error = ref("");

onMounted(async () => {
  try {
    models.value = (await listModels()).models;
    if (models.value.length > 0) {
      model.value = models.value[0];
    }
  } catch {
    models.value = [];
  }
});

async function submit() {
  const message = firstMessage.value.trim();
  if (!message || submitting.value) return;
  submitting.value = true;
  error.value = "";
  try {
    const customName = name.value.trim();
    const shouldAutoTitle = !customName;
    const project = await createProject({
      name: customName || undefined,
      auto_title: shouldAutoTitle,
      mode: mode.value,
      model: model.value || null,
      workspace_id: workspace.activeId,
    });
    if (shouldAutoTitle) {
      void projectTitles.startAutoTitle(project.id, {
        message,
        mode: mode.value,
        model: model.value || null,
        byok: readByok(),
      });
    }
    pending.set(project.id, message); // 首条消息只在前端，工作台发出后即清
    emit("created");
    router.push(`/w/${project.id}`);
  } catch (e) {
    error.value = e instanceof ApiError ? `创建失败（${e.status}）` : "创建失败";
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <form
    class="rounded-xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 p-5 space-y-4 shadow-sm"
    @submit.prevent="submit"
  >
    <div class="flex items-center justify-between gap-3">
      <div class="inline-flex rounded-lg bg-neutral-100 dark:bg-neutral-800 p-1 text-sm" role="tablist">
        <button
          type="button"
          class="px-3 py-1.5 rounded-md font-medium transition"
          :class="mode === 'engineer' ? 'bg-white dark:bg-neutral-700 shadow text-sky-600 dark:text-sky-300' : 'text-neutral-500'"
          @click="mode = 'engineer'"
        >
          ⚡ Engineer
        </button>
        <button
          type="button"
          class="px-3 py-1.5 rounded-md font-medium transition"
          :class="mode === 'team' ? 'bg-white dark:bg-neutral-700 shadow text-violet-600 dark:text-violet-300' : 'text-neutral-500'"
          @click="mode = 'team'"
        >
          👥 Team
        </button>
      </div>
      <select
        v-model="model"
        class="text-sm border border-neutral-200 dark:border-neutral-700 rounded-lg px-2 py-1.5 bg-transparent"
      >
        <option v-if="models.length === 0" value="">（服务端未配置模型）</option>
        <option v-for="m in models" :key="m" :value="m">{{ m }}</option>
      </select>
    </div>

    <textarea
      v-model="firstMessage"
      rows="3"
      class="w-full rounded-lg border border-neutral-200 dark:border-neutral-700 bg-transparent p-3 text-sm focus:outline-none focus:ring-2 focus:ring-violet-400 resize-none"
      :placeholder="mode === 'team' ? '描述你的想法，团队会分头处理：需求 → 设计 → 实现…' : '描述你的想法，Alex 直接开写…'"
    />

    <div class="flex items-center gap-3">
      <input
        v-model="name"
        class="flex-1 rounded-lg border border-neutral-200 dark:border-neutral-700 bg-transparent px-3 py-2 text-sm"
        placeholder="项目名（可选，留空由 AI 自动总结）"
      />
      <button
        type="submit"
        :disabled="!firstMessage.trim() || submitting"
        class="rounded-lg px-4 py-2 text-sm font-semibold text-white bg-gradient-to-r from-violet-600 to-sky-500 disabled:opacity-40 disabled:cursor-not-allowed hover:opacity-90 transition"
      >
        {{ submitting ? "创建中…" : "开始构建 →" }}
      </button>
    </div>
    <p v-if="error" class="text-red-500 text-sm">{{ error }}</p>
  </form>
</template>
