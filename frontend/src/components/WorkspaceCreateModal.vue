<script setup lang="ts">
import { nextTick, ref, watch } from "vue";

import { ApiError } from "../api";
import { useWorkspaceStore } from "../stores/workspace";

const emit = defineEmits<{
  created: [workspaceId: string];
}>();

const workspace = useWorkspaceStore();
const name = ref("");
const error = ref("");
const busy = ref(false);
const inputEl = ref<HTMLInputElement | null>(null);

watch(
  () => workspace.createModalOpen,
  (open) => {
    if (open) {
      name.value = "";
      error.value = "";
      busy.value = false;
      void nextTick(() => inputEl.value?.focus());
    }
  },
);

async function onSubmit() {
  const trimmed = name.value.trim();
  if (!trimmed) {
    error.value = "请输入工作区名称";
    return;
  }
  if (busy.value) return;
  busy.value = true;
  error.value = "";
  try {
    const created = await workspace.create(trimmed);
    workspace.closeCreateModal();
    emit("created", created.id);
  } catch (e) {
    error.value =
      e instanceof ApiError ? `创建工作区失败（${e.status}）` : "无法连接服务端，请确认后端已启动";
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <Teleport to="body">
    <div
      v-if="workspace.createModalOpen"
      class="fixed inset-0 z-50 flex items-center justify-center bg-black/35 backdrop-blur-[2px] p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="create-workspace-title"
      @click.self="workspace.closeCreateModal()"
      @keydown.esc="workspace.closeCreateModal()"
    >
      <form
        class="w-full max-w-[400px] rounded-[20px] bg-white border border-[#E6E6EA] shadow-[0_20px_60px_rgba(0,0,0,0.12)] p-6 space-y-4"
        @submit.prevent="onSubmit"
      >
        <div class="flex items-start justify-between gap-3">
          <div>
            <h2 id="create-workspace-title" class="text-[16px] font-semibold text-[#171717]">
              新建工作区
            </h2>
            <p class="mt-1 text-[12.5px] text-[#71717A] leading-relaxed">
              不同工作区各自管理项目列表，方便按业务或主题分组隔离。
            </p>
          </div>
          <button
            type="button"
            aria-label="关闭新建工作区弹窗"
            class="h-7 w-7 rounded-lg flex items-center justify-center text-[#71717A] hover:text-[#171717] hover:bg-[#F4F4F5] transition shrink-0"
            @click="workspace.closeCreateModal()"
          >
            <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <path stroke-linecap="round" stroke-linejoin="round" d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        <div class="space-y-1.5">
          <label for="new-workspace-name" class="text-[13px] font-medium text-[#27272A] block">
            工作区名称
          </label>
          <input
            id="new-workspace-name"
            ref="inputEl"
            v-model="name"
            type="text"
            maxlength="40"
            autocomplete="off"
            placeholder="例如：个人项目、客户端重构、演示合集"
            class="w-full h-10 rounded-xl border border-[#E4E4E7] bg-[#FAFAFA] px-3.5 text-[14px] text-[#171717] placeholder:text-[#A1A1AA] focus:bg-white focus:border-[#171717] focus:outline-none transition"
          />
        </div>

        <p v-if="error" role="alert" class="text-[12.5px] text-[#DC2626]">
          {{ error }}
        </p>

        <div class="flex justify-end gap-2 pt-1">
          <button
            type="button"
            class="h-9 px-4 rounded-xl text-[13px] font-medium text-[#52525B] hover:bg-[#F4F4F5] transition"
            @click="workspace.closeCreateModal()"
          >
            取消
          </button>
          <button
            type="submit"
            class="h-9 px-4 rounded-xl text-[13px] font-semibold bg-[#171717] text-white hover:bg-[#27272A] disabled:opacity-50 transition"
            :disabled="busy || !name.trim()"
          >
            {{ busy ? "创建中…" : "创建" }}
          </button>
        </div>
      </form>
    </div>
  </Teleport>
</template>
