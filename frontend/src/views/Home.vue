<script setup lang="ts">
import { onMounted, ref } from "vue";

import { ApiError, getHealth, listProjects, type BudgetInfo } from "../api";
import type { GatewayStatus, Project } from "../types";
import NewProjectForm from "../components/NewProjectForm.vue";
import ProjectGrid from "../components/ProjectGrid.vue";

const projects = ref<Project[]>([]);
const loading = ref(true);
const error = ref("");
const gateway = ref<GatewayStatus | null>(null);
const budget = ref<BudgetInfo | null>(null);

async function refresh() {
  loading.value = true;
  error.value = "";
  try {
    projects.value = await listProjects();
  } catch (e) {
    error.value = e instanceof ApiError ? `加载失败（${e.status}）` : "加载失败";
  } finally {
    loading.value = false;
  }
}

// 网关配错时（未配置/不可达）首页立刻提示，而不是等用户发起对话后才报错
async function refreshGateway() {
  try {
    const health = await getHealth();
    gateway.value = health.gateway;
    budget.value = health.budget;
  } catch {
    gateway.value = null;
    budget.value = null;
  }
}

onMounted(() => {
  void refresh();
  void refreshGateway();
});
</script>

<template>
  <div class="max-w-6xl mx-auto px-4 py-8 space-y-8">
    <div
      v-if="gateway && !gateway.reachable"
      class="rounded-xl bg-amber-50 dark:bg-amber-950/50 border border-amber-300 dark:border-amber-900 px-4 py-3 text-sm text-amber-900 dark:text-amber-200"
    >
      <strong>智能体对话暂不可用：</strong>
      <template v-if="!gateway.configured">未配置模型网关。</template>
      <template v-else>模型网关不可达——{{ gateway.detail }}。</template>
      下方的预置项目仍可浏览、回放与回滚。
    </div>
    <div
      v-if="budget && budget.exhausted"
      class="rounded-xl bg-amber-50 dark:bg-amber-950/50 border border-amber-300 dark:border-amber-900 px-4 py-3 text-sm text-amber-900 dark:text-amber-200"
    >
      <strong>演示暂停：</strong>今日 token 预算已用完（{{ budget.used.toLocaleString() }} / {{ budget.limit.toLocaleString() }}），明天自动恢复。
      预置项目仍可浏览、回放与回滚；也可以在工作台里填写自己的网关 Key（BYOK）继续体验。
    </div>
    <section class="grid lg:grid-cols-[1fr_minmax(340px,420px)] gap-8 items-start">
      <div class="space-y-4">
        <h1 class="text-3xl font-bold tracking-tight">
          把想法变成<span class="bg-gradient-to-r from-violet-600 to-sky-500 bg-clip-text text-transparent">能玩的应用</span>
        </h1>
        <p class="text-neutral-600 dark:text-neutral-400 max-w-prose">
          输入一句话，智能体团队会在沙箱工作区里写出真实文件，右侧实时预览点亮；
          随时对话迭代、回滚版本、一键修复运行时错误。
        </p>
      </div>
      <NewProjectForm @created="refresh" />
    </section>

    <section class="space-y-4">
      <div class="flex items-center justify-between">
        <h2 class="text-lg font-semibold">我的项目</h2>
        <button
          class="text-sm text-neutral-500 hover:text-neutral-900 dark:hover:text-neutral-100 underline underline-offset-4"
          @click="refresh"
        >
          刷新
        </button>
      </div>
      <p v-if="error" class="text-red-500 text-sm">{{ error }}</p>
      <p v-else-if="loading" class="text-neutral-500 text-sm">加载中…</p>
      <ProjectGrid v-else :projects="projects" />
    </section>
  </div>
</template>
