<script setup lang="ts">
import { ref, watch } from "vue";

import type { ChatMessage } from "../stores/agui";
import MessageBubble from "./MessageBubble.vue";

const props = defineProps<{
  pid: string;
  userEntries: { key: number; text: string }[];
  messages: ChatMessage[];
  reasoningText: string;
  reasoningActive: boolean;
  runActive: boolean;
  lastRunError: string | null;
  mode: "engineer" | "team";
  models: string[];
  model: string;
  hasByok: boolean;
}>();

const emit = defineEmits<{
  send: [payload: { message: string; mode: "engineer" | "team"; model: string | null; byok?: any }];
  stop: [];
  update: [payload: { mode?: "engineer" | "team"; model?: string }];
}>();

const input = ref("");
const showByok = ref(false);
const byokUrl = ref("");
const byokToken = ref("");
const byokModel = ref("");
const listEl = ref<HTMLElement | null>(null);

const BYOK_KEY = "atoms:byok";

function loadByok() {
  try {
    const raw = sessionStorage.getItem(BYOK_KEY);
    if (raw) {
      const v = JSON.parse(raw);
      byokUrl.value = v.base_url || "";
      byokToken.value = v.token || "";
      byokModel.value = v.model || "";
    }
  } catch {
    /* ignore */
  }
}
loadByok();

function saveByok() {
  const has = Boolean(byokUrl.value.trim() && byokToken.value.trim());
  try {
    if (has) {
      sessionStorage.setItem(
        BYOK_KEY,
        JSON.stringify({ base_url: byokUrl.value.trim(), token: byokToken.value.trim(), model: byokModel.value.trim() || null }),
      );
    } else {
      sessionStorage.removeItem(BYOK_KEY);
    }
  } catch {
    /* ignore */
  }
  showByok.value = false;
  emit("update", {});
}

function currentByok(): any | undefined {
  try {
    const raw = sessionStorage.getItem(BYOK_KEY);
    if (raw) return JSON.parse(raw);
  } catch {
    /* ignore */
  }
  return undefined;
}

function submit() {
  const text = input.value.trim();
  if (!text || props.runActive) return;
  input.value = "";
  emit("send", {
    message: text,
    mode: props.mode,
    model: props.model || null,
    byok: currentByok(),
  });
}

// 新消息时滚动到底
watch(
  () => [props.messages.length, props.messages.at(-1)?.text, props.userEntries.length, props.reasoningText],
  () => {
    requestAnimationFrame(() => {
      listEl.value?.scrollTo({ top: listEl.value.scrollHeight });
    });
  },
);
</script>

<template>
  <div class="h-full flex flex-col">
    <!-- 消息区 -->
    <div ref="listEl" class="flex-1 overflow-y-auto px-4 py-4 space-y-4">
      <template v-for="(entry, i) in userEntries" :key="'u' + entry.key">
        <MessageBubble role="user" :text="entry.text" />
        <MessageBubble
          v-if="messages[i]"
          :key="messages[i].id"
          role="assistant"
          :agent="messages[i].agent"
          :text="messages[i].text"
          :streaming="!messages[i].done"
        />
      </template>
      <MessageBubble
        v-for="m in messages.slice(userEntries.length)"
        :key="m.id"
        role="assistant"
        :agent="m.agent"
        :text="m.text"
        :streaming="!m.done && runActive"
      />

      <div
        v-if="reasoningText"
        class="rounded-xl border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-neutral-900/60 px-3 py-2"
      >
        <details :open="reasoningActive">
          <summary class="text-xs text-neutral-500 cursor-pointer select-none">
            {{ reasoningActive ? "🧠 思考中…" : "🧠 思考过程" }}
          </summary>
          <p class="text-xs text-neutral-500 mt-2 whitespace-pre-wrap leading-relaxed max-h-48 overflow-y-auto">{{ reasoningText }}</p>
        </details>
      </div>

      <div v-if="runActive && messages.length === 0 && !reasoningText" class="flex items-center gap-2 text-sm text-neutral-500 px-1">
        <span class="w-2 h-2 rounded-full bg-violet-500 animate-bounce"></span>
        <span class="w-2 h-2 rounded-full bg-violet-500 animate-bounce [animation-delay:120ms]"></span>
        <span class="w-2 h-2 rounded-full bg-violet-500 animate-bounce [animation-delay:240ms]"></span>
        <span class="ml-1">智能体工作中…</span>
      </div>

      <div
        v-if="lastRunError"
        class="rounded-xl bg-red-50 dark:bg-red-950/50 border border-red-200 dark:border-red-900 px-3 py-2 text-sm text-red-600 dark:text-red-400"
      >
        ⚠ {{ lastRunError }}
      </div>
    </div>

    <!-- 输入区 -->
    <div class="border-t border-neutral-200 dark:border-neutral-800 p-3 space-y-2">
      <div class="flex items-center gap-2">
        <div class="inline-flex rounded-lg bg-neutral-100 dark:bg-neutral-800 p-0.5 text-xs">
          <button
            class="px-2.5 py-1 rounded-md font-medium transition"
            :class="mode === 'engineer' ? 'bg-white dark:bg-neutral-700 shadow text-sky-600' : 'text-neutral-500'"
            @click="emit('update', { mode: 'engineer' })"
          >
            ⚡ Engineer
          </button>
          <button
            class="px-2.5 py-1 rounded-md font-medium transition"
            :class="mode === 'team' ? 'bg-white dark:bg-neutral-700 shadow text-violet-600' : 'text-neutral-500'"
            @click="emit('update', { mode: 'team' })"
          >
            👥 Team
          </button>
        </div>
        <select
          :value="model"
          class="text-xs border border-neutral-200 dark:border-neutral-700 rounded-lg px-2 py-1.5 bg-transparent max-w-[140px]"
          @change="emit('update', { model: ($event.target as HTMLSelectElement).value })"
        >
          <option value="">默认模型</option>
          <option v-for="m in models" :key="m" :value="m">{{ m }}</option>
        </select>
        <button
          class="ml-auto text-xs px-2 py-1.5 rounded-lg border border-neutral-200 dark:border-neutral-700 hover:border-violet-400 transition"
          :class="hasByok ? 'text-emerald-600 border-emerald-300' : 'text-neutral-500'"
          title="自带网关 Key（仅存浏览器 sessionStorage）"
          @click="showByok = true"
        >
          🔑 {{ hasByok ? "BYOK 已配置" : "BYOK" }}
        </button>
      </div>

      <div class="flex items-end gap-2">
        <textarea
          v-model="input"
          rows="2"
          class="flex-1 resize-none rounded-xl border border-neutral-200 dark:border-neutral-700 bg-transparent p-3 text-sm focus:outline-none focus:ring-2 focus:ring-violet-400"
          placeholder="继续描述你想要的改动…（@alex / @emma / @bob 指定角色）"
          :disabled="runActive"
          @keydown.enter.exact.prevent="submit"
        ></textarea>
        <button
          v-if="!runActive"
          class="rounded-xl px-4 py-2.5 text-sm font-semibold text-white bg-gradient-to-r from-violet-600 to-sky-500 disabled:opacity-40 hover:opacity-90 transition"
          :disabled="!input.trim()"
          @click="submit"
        >
          发送
        </button>
        <button
          v-else
          class="rounded-xl px-4 py-2.5 text-sm font-semibold text-white bg-red-500 hover:bg-red-400 transition"
          @click="emit('stop')"
        >
          ■ 停止
        </button>
      </div>
    </div>

    <!-- BYOK 弹窗 -->
    <div v-if="showByok" class="fixed inset-0 bg-black/40 flex items-center justify-center z-50" @click.self="showByok = false">
      <div class="bg-white dark:bg-neutral-900 rounded-2xl p-5 w-[min(420px,90vw)] space-y-3 shadow-xl">
        <h3 class="font-semibold">自带网关凭证（BYOK）</h3>
        <p class="text-xs text-neutral-500">
          Anthropic 协议兼容网关。只存本浏览器 sessionStorage，不落服务端数据库；带 Key 的请求不消耗本站 token 预算。
        </p>
        <input v-model="byokUrl" class="w-full rounded-lg border border-neutral-200 dark:border-neutral-700 bg-transparent px-3 py-2 text-sm" placeholder="Base URL（如 https://your-gateway/v1）" />
        <input v-model="byokToken" type="password" class="w-full rounded-lg border border-neutral-200 dark:border-neutral-700 bg-transparent px-3 py-2 text-sm" placeholder="Token" />
        <input v-model="byokModel" class="w-full rounded-lg border border-neutral-200 dark:border-neutral-700 bg-transparent px-3 py-2 text-sm" placeholder="模型名（可选）" />
        <div class="flex justify-end gap-2 pt-1">
          <button class="text-sm px-3 py-1.5 rounded-lg text-neutral-500 hover:bg-neutral-100 dark:hover:bg-neutral-800" @click="showByok = false">取消</button>
          <button class="text-sm px-4 py-1.5 rounded-lg bg-violet-600 text-white hover:bg-violet-500" @click="saveByok">保存</button>
        </div>
      </div>
    </div>
  </div>
</template>
