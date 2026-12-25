<script setup lang="ts">
import { ref } from "vue";

import {
  createScheduledTask,
  formatScheduleLabel,
  loadScheduledTasks,
  saveScheduledTasks,
  type ScheduleCadence,
  type ScheduledTask,
} from "../projectsMeta";
import type { Project } from "../types";

const props = defineProps<{
  projects: Project[];
}>();

const tasks = ref<ScheduledTask[]>(loadScheduledTasks());
const formOpen = ref(false);

const name = ref("");
const prompt = ref("");
const cadence = ref<ScheduleCadence>("daily");
const time = ref("09:00");
const selectedProjectId = ref("");
const formError = ref("");

function persist() {
  saveScheduledTasks(tasks.value);
}

function resetForm() {
  name.value = "";
  prompt.value = "";
  cadence.value = "daily";
  time.value = "09:00";
  selectedProjectId.value = "";
  formError.value = "";
}

function openCreateForm() {
  resetForm();
  formOpen.value = true;
}

function submitTask() {
  if (!name.value.trim()) {
    formError.value = "请填写任务名称";
    return;
  }
  if (!prompt.value.trim()) {
    formError.value = "请填写执行指令";
    return;
  }
  const target = props.projects.find((p) => p.id === selectedProjectId.value) ?? null;
  const created = createScheduledTask({
    name: name.value,
    prompt: prompt.value,
    cadence: cadence.value,
    time: time.value,
    projectId: target?.id ?? null,
    projectName: target?.name ?? null,
  });
  tasks.value = [created, ...tasks.value];
  persist();
  formOpen.value = false;
  resetForm();
}

function toggleTask(id: string) {
  tasks.value = tasks.value.map((t) => (t.id === id ? { ...t, enabled: !t.enabled } : t));
  persist();
}

function removeTask(id: string) {
  tasks.value = tasks.value.filter((t) => t.id !== id);
  persist();
}
</script>

<template>
  <section class="w-full max-w-[1160px] mx-auto px-5 sm:px-9 pt-7 sm:pt-9 pb-14">
    <!-- Header -->
    <div class="flex flex-wrap items-center justify-between gap-4 mb-5">
      <div>
        <div class="flex flex-wrap items-center gap-2.5">
          <h1 class="text-[22px] sm:text-[24px] font-semibold tracking-[-0.02em] text-[#171717]">
            定时任务
          </h1>
          <span class="px-2 py-0.5 rounded-md bg-[#FEF3C7] border border-[#FDE68A] text-[11px] font-medium text-[#92400E]">
            本地规划草稿
          </span>
        </div>
        <p class="mt-1 text-[13px] text-[#71717A]">
          用于规划后续周期性指令草稿，暂未接入后端定时调度执行器。
        </p>
      </div>

      <button
        type="button"
        class="inline-flex items-center gap-1.5 h-9 px-4 rounded-xl bg-[#171717] hover:bg-[#27272A] text-[13px] font-medium text-white transition whitespace-nowrap"
        @click="formOpen ? (formOpen = false) : openCreateForm()"
      >
        <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <path stroke-linecap="round" stroke-linejoin="round" d="M12 5v14M5 12h14" />
        </svg>
        <span>{{ formOpen ? "收起表单" : "新建规划草稿" }}</span>
      </button>
    </div>

    <!-- Honest Local-Only Notice Banner -->
    <div
      role="status"
      class="mb-6 rounded-2xl bg-[#FFFBEB] border border-[#FDE68A] px-4 py-3 flex items-start gap-2.5 text-[12.5px] leading-relaxed text-[#92400E]"
    >
      <svg class="w-4 h-4 shrink-0 mt-0.5 text-[#D97706]" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" aria-hidden="true">
        <circle cx="12" cy="12" r="9" />
        <path stroke-linecap="round" d="M12 8v4m0 3.5h.01" />
      </svg>
      <span>
        当前版本仅将任务草稿保存在当前浏览器的 <code class="font-mono text-[11.5px] px-1 py-0.5 rounded bg-[#FEF3C7]">localStorage</code> 中，<strong>暂未接入后端定时调度器，不会按时间自动触发智能体执行</strong>。
      </span>
    </div>

    <!-- Inline Create Form -->
    <form
      v-if="formOpen"
      class="mb-6 rounded-2xl bg-white border border-[#E6E6EA] shadow-[0_2px_12px_rgba(0,0,0,0.03)] p-5 space-y-4"
      @submit.prevent="submitTask"
    >
      <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div>
          <label class="block text-[12px] font-medium text-[#52525B] mb-1.5" for="sched-name">
            任务名称
          </label>
          <input
            id="sched-name"
            v-model="name"
            type="text"
            maxlength="60"
            placeholder="例如：每日竞品动态汇总"
            class="w-full h-10 px-3 rounded-xl bg-[#FAFAFA] border border-[#E6E6EA] text-[13px] text-[#171717] placeholder:text-[#A1A1AA] focus:outline-none focus:border-[#A1A1AA]"
          />
        </div>

        <div class="grid grid-cols-2 gap-3">
          <div>
            <label class="block text-[12px] font-medium text-[#52525B] mb-1.5" for="sched-cadence">
              执行频率
            </label>
            <select
              id="sched-cadence"
              v-model="cadence"
              class="w-full h-10 px-3 rounded-xl bg-[#FAFAFA] border border-[#E6E6EA] text-[13px] text-[#171717] focus:outline-none focus:border-[#A1A1AA]"
            >
              <option value="daily">每天</option>
              <option value="weekly">每周</option>
              <option value="monthly">每月</option>
              <option value="once">单次</option>
            </select>
          </div>

          <div>
            <label class="block text-[12px] font-medium text-[#52525B] mb-1.5" for="sched-time">
              执行时间
            </label>
            <input
              id="sched-time"
              v-model="time"
              type="time"
              class="w-full h-10 px-3 rounded-xl bg-[#FAFAFA] border border-[#E6E6EA] text-[13px] text-[#171717] focus:outline-none focus:border-[#A1A1AA]"
            />
          </div>
        </div>
      </div>

      <div>
        <label class="block text-[12px] font-medium text-[#52525B] mb-1.5" for="sched-project">
          关联项目（可选）
        </label>
        <select
          id="sched-project"
          v-model="selectedProjectId"
          class="w-full h-10 px-3 rounded-xl bg-[#FAFAFA] border border-[#E6E6EA] text-[13px] text-[#171717] focus:outline-none focus:border-[#A1A1AA]"
        >
          <option value="">不限定项目（执行时新建）</option>
          <option v-for="p in projects" :key="p.id" :value="p.id">
            {{ p.name }}
          </option>
        </select>
      </div>

      <div>
        <label class="block text-[12px] font-medium text-[#52525B] mb-1.5" for="sched-prompt">
          执行指令
        </label>
        <textarea
          id="sched-prompt"
          v-model="prompt"
          rows="3"
          placeholder="例如：让 @iris 汇总本周竞品更新并输出 Markdown 简报"
          class="w-full p-3 rounded-xl bg-[#FAFAFA] border border-[#E6E6EA] text-[13px] text-[#171717] placeholder:text-[#A1A1AA] focus:outline-none focus:border-[#A1A1AA] resize-none"
        />
      </div>

      <div v-if="formError" role="alert" class="text-[12px] text-[#B91C1C]">
        {{ formError }}
      </div>

      <div class="flex items-center justify-end gap-2.5 pt-1">
        <button
          type="button"
          class="h-9 px-4 rounded-xl text-[13px] font-medium text-[#52525B] hover:bg-[#F4F4F5] transition"
          @click="formOpen = false"
        >
          取消
        </button>
        <button
          type="submit"
          class="h-9 px-4 rounded-xl bg-[#171717] hover:bg-[#27272A] text-[13px] font-medium text-white transition"
        >
          保存任务
        </button>
      </div>
    </form>

    <!-- Empty State -->
    <div
      v-if="tasks.length === 0 && !formOpen"
      class="rounded-2xl border border-dashed border-[#E2E2E7] bg-white/80 px-6 py-16 text-center"
    >
      <div class="mx-auto mb-3.5 w-11 h-11 rounded-2xl bg-[#F4F4F5] flex items-center justify-center text-[#71717A]">
        <svg class="w-5 h-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75">
          <circle cx="12" cy="12" r="9" />
          <path stroke-linecap="round" stroke-linejoin="round" d="M12 7v5l3.2 2" />
        </svg>
      </div>
      <div class="text-[15px] font-medium text-[#171717]">还没有任务草稿</div>
      <p class="mt-1.5 text-[13px] text-[#71717A]">
        创建一个本地规划草稿，先整理好频率与提示词，后续接入调度器即可直接复用。
      </p>
      <button
        type="button"
        class="mt-5 inline-flex items-center h-9 px-4 rounded-xl bg-[#171717] hover:bg-[#27272A] text-[13px] font-medium text-white transition"
        @click="openCreateForm"
      >
        创建第一个草稿
      </button>
    </div>

    <!-- Tasks List -->
    <div v-else-if="tasks.length > 0" class="space-y-3">
      <div
        v-for="task in tasks"
        :key="task.id"
        class="rounded-2xl bg-white border border-[#E6E6EA] px-5 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4 transition"
        :class="task.enabled ? '' : 'opacity-70'"
      >
        <div class="min-w-0 flex-1 space-y-1.5">
          <div class="flex flex-wrap items-center gap-2">
            <h2 class="text-[14px] font-semibold text-[#171717] truncate">
              {{ task.name }}
            </h2>
            <span class="px-2 py-0.5 rounded-md bg-[#F4F4F5] text-[11px] font-medium text-[#52525B] tabular-nums">
              {{ formatScheduleLabel(task.cadence, task.time) }}
            </span>
            <span
              v-if="task.projectName"
              class="px-2 py-0.5 rounded-md bg-[#EEF2FF] text-[11px] font-medium text-[#2563EB] truncate max-w-[200px]"
            >
              {{ task.projectName }}
            </span>
          </div>
          <p class="text-[13px] text-[#52525B] line-clamp-2">
            {{ task.prompt }}
          </p>
        </div>

        <div class="flex items-center gap-3 shrink-0">
          <button
            type="button"
            role="switch"
            :aria-checked="task.enabled"
            :aria-label="task.enabled ? `暂停任务：${task.name}` : `启用任务：${task.name}`"
            class="relative inline-flex h-6 w-11 items-center rounded-full transition"
            :class="task.enabled ? 'bg-[#171717]' : 'bg-[#D4D4D8]'"
            @click="toggleTask(task.id)"
          >
            <span
              class="inline-block h-4 w-4 transform rounded-full bg-white transition"
              :class="task.enabled ? 'translate-x-6' : 'translate-x-1'"
            />
          </button>

          <button
            type="button"
            :aria-label="`删除任务：${task.name}`"
            title="删除任务"
            class="h-8 w-8 rounded-lg flex items-center justify-center text-[#71717A] hover:text-[#DC2626] hover:bg-[#FEF2F2] transition"
            @click="removeTask(task.id)"
          >
            <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
              <path stroke-linecap="round" stroke-linejoin="round" d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 002 2h6a2 2 0 002-2l1-12M9 7V4a1 1 0 011-1h4a1 1 0 011 1v3" />
            </svg>
          </button>
        </div>
      </div>
    </div>
  </section>
</template>
