<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useRouter } from "vue-router";

import { ApiError, createProject } from "../api";
import { readByok } from "../byok";
import {
  createBreakoutState,
  movePaddleTo,
  shiftPaddle,
  stepBreakout,
  type BreakoutEvent,
  type BreakoutState,
  type CharBoxInput,
} from "../games/breakout";
import {
  filterGameExamples,
  GAME_AVATARS,
  GAME_CATEGORIES,
  type GameCategory,
  type GameExample,
} from "../games/examples";
import { projectPath } from "../projectPath";
import { useByokStore } from "../stores/byok";
import { usePendingStore } from "../stores/pending";
import { useProjectTitlesStore } from "../stores/projectTitles";
import { useWorkspaceStore } from "../stores/workspace";
import ShimmerImage from "./ShimmerImage.vue";

const props = defineProps<{
  models: string[];
}>();

const emit = defineEmits<{
  created: [];
  exitGames: [];
}>();

const TITLE_CHARS = "你想创建什么游戏?".split("");

const router = useRouter();
const byok = useByokStore();
const pending = usePendingStore();
const workspace = useWorkspaceStore();

// ---- Composer State ----
const prompt = ref("");
const projectName = ref("");
const showNameRow = ref(false);
const model = ref("");
const submitting = ref(false);
const error = ref("");
const textareaEl = ref<HTMLTextAreaElement | null>(null);
const composerCardEl = ref<HTMLElement | null>(null);

// ---- Game Examples Gallery State ----
const selectedCategory = ref<GameCategory>("全部");
const filteredExamples = computed(() => filterGameExamples(selectedCategory.value));

// ---- Breakout Mini-Game State ----
const heroStageEl = ref<HTMLElement | null>(null);
const canvasEl = ref<HTMLCanvasElement | null>(null);
const charSpanEls = ref<(HTMLElement | null)[]>([]);

const gameActive = ref(false);
const gameStatus = ref<"playing" | "paused" | "won" | "lost">("playing");
const score = ref(0);
const totalTargets = ref(17);
const lives = ref(3);
const maxLives = ref(3);
const charAlive = ref<boolean[]>(TITLE_CHARS.map(() => true));

let gameState: BreakoutState | null = null;
let rafId: number | null = null;
let lastFrameTs = 0;
let spreadProgress = 0;
let avatarHomeCenters: Array<{ x: number; y: number }> = [];
const avatarImages: HTMLImageElement[] = [];
const pressedKeys = new Set<string>();
let audioCtx: AudioContext | null = null;

watch(
  () => props.models,
  (list) => {
    if (!model.value && list.length > 0) {
      model.value = list[0];
    }
  },
  { immediate: true },
);

function setCharSpanRef(el: unknown, idx: number) {
  charSpanEls.value[idx] = el instanceof HTMLElement ? el : null;
}

function playTone(freq: number, duration = 0.08, type: OscillatorType = "sine", gainVal = 0.06) {
  if (typeof window === "undefined") return;
  try {
    const AudioCtor =
      window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtor) return;
    if (!audioCtx) audioCtx = new AudioCtor();
    if (audioCtx.state === "suspended") {
      void audioCtx.resume();
    }
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, audioCtx.currentTime);
    gain.gain.setValueAtTime(gainVal, audioCtx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + duration);
    osc.connect(gain);
    gain.connect(audioCtx.destination);
    osc.start();
    osc.stop(audioCtx.currentTime + duration);
  } catch {
    /* 无音频环境静默忽略 */
  }
}

function handleBreakoutEvents(events: BreakoutEvent[]) {
  for (const ev of events) {
    if (ev.kind === "paddle") {
      playTone(340, 0.06, "triangle", 0.05);
    } else if (ev.kind === "char") {
      playTone(580 + score.value * 18, 0.08, "sine", 0.06);
    } else if (ev.kind === "avatar") {
      playTone(680 + score.value * 22, 0.1, "triangle", 0.07);
    } else if (ev.kind === "miss") {
      playTone(190, 0.16, "sawtooth", 0.05);
    } else if (ev.kind === "win") {
      playTone(523, 0.1, "triangle", 0.07);
      setTimeout(() => playTone(659, 0.1, "triangle", 0.07), 90);
      setTimeout(() => playTone(784, 0.16, "triangle", 0.08), 180);
    }
  }
}

function syncReactiveHud() {
  if (!gameState) return;
  score.value = gameState.score;
  totalTargets.value = gameState.totalTargets;
  lives.value = gameState.lives;
  maxLives.value = gameState.maxLives;
  gameStatus.value = gameState.status;
  for (let i = 0; i < gameState.chars.length; i++) {
    if (charAlive.value[i] !== gameState.chars[i].alive) {
      charAlive.value[i] = gameState.chars[i].alive;
    }
  }
}

function resizeCanvas(width: number, height: number) {
  const canvas = canvasEl.value;
  if (!canvas) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.round(width * dpr);
  canvas.height = Math.round(height * dpr);
  canvas.style.width = `${width}px`;
  canvas.style.height = `${height}px`;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
}

function drawFrame() {
  const canvas = canvasEl.value;
  const state = gameState;
  if (!canvas || !state) return;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  ctx.clearRect(0, 0, state.width, state.height);

  // 1. 绘制 8 个浮动智能体圆形目标（带入场展开缓动）
  const ease = 1 - Math.pow(1 - Math.min(1, spreadProgress), 3);
  for (let i = 0; i < state.avatars.length; i++) {
    const av = state.avatars[i];
    if (!av.alive) continue;
    const home = avatarHomeCenters[i] ?? { x: av.x, y: av.y };
    const drawX = home.x + (av.x - home.x) * ease;
    const drawY = home.y + (av.y - home.y) * ease;
    const img = avatarImages[i];

    ctx.save();
    ctx.shadowColor = "rgba(15, 23, 42, 0.10)";
    ctx.shadowBlur = 12;
    ctx.shadowOffsetY = 4;
    ctx.beginPath();
    ctx.arc(drawX, drawY, av.radius, 0, Math.PI * 2);
    ctx.fillStyle = "#FFFFFF";
    ctx.fill();
    ctx.restore();

    ctx.save();
    ctx.beginPath();
    ctx.arc(drawX, drawY, av.radius - 1, 0, Math.PI * 2);
    ctx.clip();
    if (img && img.complete && img.naturalWidth > 0) {
      ctx.drawImage(
        img,
        drawX - av.radius,
        drawY - av.radius,
        av.radius * 2,
        av.radius * 2,
      );
    } else {
      ctx.fillStyle = av.color;
      ctx.fill();
    }
    ctx.restore();

    // 柔和白色外圈
    ctx.beginPath();
    ctx.arc(drawX, drawY, av.radius, 0, Math.PI * 2);
    ctx.strokeStyle = "rgba(255, 255, 255, 0.92)";
    ctx.lineWidth = 2;
    ctx.stroke();
  }

  // 2. 绘制击碎粒子特效
  for (const p of state.particles) {
    const alpha = Math.max(0, p.life / p.maxLife);
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.fillStyle = p.color;
    ctx.beginPath();
    ctx.arc(p.x, p.y, p.radius * (0.5 + 0.5 * alpha), 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  // 3. 绘制渐变挡板（位于输入框卡片顶边）
  const { paddle } = state;
  const padRadius = paddle.height / 2;
  const padGrad = ctx.createLinearGradient(paddle.x, paddle.y, paddle.x + paddle.width, paddle.y);
  padGrad.addColorStop(0, "#FB923C");
  padGrad.addColorStop(0.38, "#F472B6");
  padGrad.addColorStop(0.72, "#60A5FA");
  padGrad.addColorStop(1, "#3B82F6");

  ctx.save();
  ctx.shadowColor = "rgba(59, 130, 246, 0.28)";
  ctx.shadowBlur = 10;
  ctx.shadowOffsetY = 2;
  ctx.fillStyle = padGrad;
  ctx.beginPath();
  ctx.roundRect(paddle.x, paddle.y, paddle.width, paddle.height, padRadius);
  ctx.fill();
  ctx.restore();

  // 4. 绘制弹珠拖尾与发光弹珠本体
  const { ball } = state;
  for (let i = ball.trail.length - 1; i >= 0; i--) {
    const pt = ball.trail[i];
    const ratio = 1 - i / Math.max(1, ball.trail.length);
    const r = ball.radius * (0.28 + 0.68 * ratio);
    ctx.save();
    ctx.globalAlpha = ratio * 0.42;
    const tGrad = ctx.createRadialGradient(pt.x, pt.y, 0, pt.x, pt.y, r * 1.4);
    tGrad.addColorStop(0, i < 5 ? "#A855F7" : "#FB7185");
    tGrad.addColorStop(1, "rgba(251, 146, 60, 0)");
    ctx.fillStyle = tGrad;
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, r * 1.3, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  ctx.save();
  ctx.shadowColor = "rgba(139, 92, 246, 0.42)";
  ctx.shadowBlur = 14;
  const ballGrad = ctx.createLinearGradient(
    ball.x - ball.radius,
    ball.y - ball.radius,
    ball.x + ball.radius,
    ball.y + ball.radius,
  );
  ballGrad.addColorStop(0, "#F97316");
  ballGrad.addColorStop(0.5, "#EC4899");
  ballGrad.addColorStop(1, "#6366F1");
  ctx.fillStyle = ballGrad;
  ctx.beginPath();
  ctx.arc(ball.x, ball.y, ball.radius, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function loop(ts: number) {
  if (!gameActive.value || !gameState) return;
  const dt = lastFrameTs ? Math.min(0.032, (ts - lastFrameTs) / 1000) : 0.016;
  lastFrameTs = ts;

  if (spreadProgress < 1) {
    spreadProgress = Math.min(1, spreadProgress + dt * 2.6);
  }

  // 键盘左右移动挡板
  if (gameState.status === "playing") {
    const moveStep = 640 * dt;
    if (pressedKeys.has("ArrowLeft") || pressedKeys.has("a") || pressedKeys.has("A")) {
      shiftPaddle(gameState, -moveStep);
    }
    if (pressedKeys.has("ArrowRight") || pressedKeys.has("d") || pressedKeys.has("D")) {
      shiftPaddle(gameState, moveStep);
    }
  }

  const events = stepBreakout(gameState, dt);
  if (events.length > 0) {
    handleBreakoutEvents(events);
  }
  syncReactiveHud();
  drawFrame();

  rafId = requestAnimationFrame(loop);
}

function stopLoop() {
  if (rafId !== null) {
    cancelAnimationFrame(rafId);
    rafId = null;
  }
  lastFrameTs = 0;
}

async function startBreakout() {
  stopLoop();
  charAlive.value = TITLE_CHARS.map(() => true);
  gameActive.value = true;
  await nextTick();

  const stage = heroStageEl.value;
  if (!stage) return;
  const stageRect = stage.getBoundingClientRect();
  const width = Math.max(320, Math.round(stageRect.width));
  const height = Math.max(460, Math.round(stageRect.height));

  // 读取 9 个汉字的实际像素坐标，确保弹珠精准击碎对应的每一个字
  const charBoxes: CharBoxInput[] = TITLE_CHARS.map((char, idx) => {
    const el = charSpanEls.value[idx];
    if (el) {
      const r = el.getBoundingClientRect();
      return {
        char,
        x: r.left - stageRect.left,
        y: r.top - stageRect.top,
        width: Math.max(18, r.width),
        height: Math.max(28, r.height),
      };
    }
    return {
      char,
      x: width / 2 - 180 + idx * 40,
      y: 250,
      width: 36,
      height: 44,
    };
  });

  // 将挡板精准贴在输入框卡片顶部上方 10px 处
  const composerRect = composerCardEl.value?.getBoundingClientRect();
  const paddleY = composerRect
    ? Math.max(260, Math.round(composerRect.top - stageRect.top - 14))
    : Math.round(height - 170);

  // 记录 8 个头像的初始居中横排坐标，用于丝滑展开动画
  const rowWidth = 280;
  const rowStartX = width / 2 - rowWidth / 2 + 18;
  const rowY = Math.max(96, (charBoxes[0]?.y ?? 240) - 54);
  avatarHomeCenters = GAME_AVATARS.map((_, i) => ({
    x: rowStartX + i * (rowWidth / 8),
    y: rowY,
  }));

  gameState = createBreakoutState({
    width,
    height,
    paddleY,
    charBoxes,
    avatarCount: GAME_AVATARS.length,
  });

  spreadProgress = 0;
  resizeCanvas(width, height);
  syncReactiveHud();
  drawFrame();
  playTone(520, 0.08, "triangle", 0.06);
  rafId = requestAnimationFrame(loop);
}

function togglePause() {
  if (!gameState) return;
  if (gameState.status === "playing") {
    gameState.status = "paused";
    syncReactiveHud();
  } else if (gameState.status === "paused") {
    gameState.status = "playing";
    lastFrameTs = 0;
    syncReactiveHud();
  }
}

function exitBreakout() {
  stopLoop();
  gameActive.value = false;
  gameState = null;
  charAlive.value = TITLE_CHARS.map(() => true);
}

function onStagePointerMove(ev: PointerEvent) {
  if (!gameActive.value || !gameState || !heroStageEl.value) return;
  if (gameState.status !== "playing") return;
  const rect = heroStageEl.value.getBoundingClientRect();
  movePaddleTo(gameState, ev.clientX - rect.left);
}

function onKeydown(ev: KeyboardEvent) {
  if (!gameActive.value) return;
  const tag = (ev.target as HTMLElement | null)?.tagName;
  if (tag === "TEXTAREA" || tag === "INPUT") return;
  if (ev.key === "Escape") {
    ev.preventDefault();
    exitBreakout();
    return;
  }
  if (ev.key === " " && gameState && (gameState.status === "playing" || gameState.status === "paused")) {
    ev.preventDefault();
    togglePause();
    return;
  }
  if (["ArrowLeft", "ArrowRight", "a", "A", "d", "D"].includes(ev.key)) {
    pressedKeys.add(ev.key);
  }
}

function onKeyup(ev: KeyboardEvent) {
  pressedKeys.delete(ev.key);
}

// ---- Composer & Examples Actions ----
function selectExample(ex: GameExample) {
  prompt.value = ex.prompt;
  projectName.value = ex.title;
  error.value = "";
  nextTick(() => {
    textareaEl.value?.focus();
    heroStageEl.value?.scrollIntoView({ behavior: "smooth", block: "start" });
  });
}

function onPromptKeydown(e: KeyboardEvent) {
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    void submit();
  }
}

async function submit() {
  const message = prompt.value.trim();
  if (!message || submitting.value) return;
  submitting.value = true;
  error.value = "";
  try {
    const projectTitles = useProjectTitlesStore();
    const selectedModel =
      byok.configured && byok.config?.model ? byok.config.model : model.value || null;
    const customName = projectName.value.trim();
    const shouldAutoTitle = !customName;
    const project = await createProject({
      name: customName || undefined,
      auto_title: shouldAutoTitle,
      mode: "engineer",
      model: selectedModel,
      workspace_id: workspace.activeId,
    });
    if (shouldAutoTitle) {
      void projectTitles.startAutoTitle(project.id, {
        message,
        mode: "engineer",
        model: selectedModel,
        byok: readByok(),
      });
    }
    pending.set(project.id, message);
    emit("created");
    router.push(projectPath(project));
  } catch (e) {
    error.value =
      e instanceof ApiError
        ? `创建失败（${e.status}），请确认后端服务已启动`
        : "无法连接到服务端，请确认后端已运行";
  } finally {
    submitting.value = false;
  }
}

onMounted(() => {
  // 预加载 8 个头像图片用于 Canvas 渲染
  for (let i = 0; i < GAME_AVATARS.length; i++) {
    const img = new Image();
    img.src = GAME_AVATARS[i];
    avatarImages[i] = img;
  }
  window.addEventListener("keydown", onKeydown);
  window.addEventListener("keyup", onKeyup);
});

onBeforeUnmount(() => {
  stopLoop();
  window.removeEventListener("keydown", onKeydown);
  window.removeEventListener("keyup", onKeyup);
  if (audioCtx) {
    void audioCtx.close().catch(() => {});
    audioCtx = null;
  }
});
</script>

<template>
  <div class="relative w-full min-h-full shrink-0 bg-[#FAFAFC] text-[#171717] flex flex-col">
    <!-- Subtle Light Retro Pixel Mosaic Backdrop -->
    <div
      class="pointer-events-none absolute inset-0 overflow-hidden opacity-75"
      aria-hidden="true"
    >
      <svg class="w-full h-full" xmlns="http://www.w3.org/2000/svg">
        <defs>
          <pattern id="atoms-game-pixels" width="220" height="180" patternUnits="userSpaceOnUse">
            <rect x="18" y="14" width="16" height="4" rx="1" fill="#E8EBF7" />
            <rect x="18" y="20" width="16" height="4" rx="1" fill="#E8EBF7" />
            <rect x="18" y="26" width="16" height="4" rx="1" fill="#E8EBF7" />
            <rect x="92" y="42" width="14" height="4" rx="1" fill="#ECEEF9" />
            <rect x="86" y="48" width="26" height="4" rx="1" fill="#ECEEF9" />
            <rect x="92" y="54" width="14" height="4" rx="1" fill="#ECEEF9" />
            <rect x="168" y="22" width="18" height="4" rx="1" fill="#E5E8F6" />
            <rect x="168" y="28" width="18" height="4" rx="1" fill="#E5E8F6" />
            <rect x="168" y="34" width="18" height="4" rx="1" fill="#E5E8F6" />
            <rect x="44" y="110" width="22" height="4" rx="1" fill="#ECEEF9" />
            <rect x="44" y="116" width="22" height="4" rx="1" fill="#ECEEF9" />
            <rect x="44" y="122" width="22" height="4" rx="1" fill="#ECEEF9" />
            <rect x="136" y="128" width="12" height="4" rx="1" fill="#E6E9F7" />
            <rect x="130" y="134" width="24" height="4" rx="1" fill="#E6E9F7" />
            <rect x="136" y="140" width="12" height="4" rx="1" fill="#E6E9F7" />
            <rect x="196" y="96" width="8" height="8" rx="1.5" fill="#EEF0FA" />
          </pattern>
        </defs>
        <rect width="100%" height="100%" fill="url(#atoms-game-pixels)" />
      </svg>
    </div>

    <!-- Hero & Interactive Breakout Playfield -->
    <section
      ref="heroStageEl"
      class="relative z-10 shrink-0 w-full max-w-[1160px] mx-auto px-4 sm:px-8 pt-12 sm:pt-16 pb-10 flex flex-col items-center select-none"
      :class="gameActive ? 'min-h-[540px]' : ''"
      @pointermove="onStagePointerMove"
    >
      <!-- Active Breakout Top HUD Bar (评分 X / 17 + 3 颗像素红心 + 暂停 / 退出) -->
      <div
        v-if="gameActive"
        class="absolute top-3 left-4 right-4 sm:left-8 sm:right-8 z-30 flex items-center justify-between gap-4"
      >
        <div class="flex items-center gap-3 text-[13.5px] font-medium text-[#27272A]">
          <span class="inline-flex items-center gap-2">
            <span class="w-2 h-2 rounded-full bg-[#3B82F6]"></span>
            <span class="tabular-nums">评分 {{ score }} / {{ totalTargets }}</span>
          </span>

          <!-- 3 Pixel Hearts -->
          <div class="flex items-center gap-1" :aria-label="`剩余生命 ${lives} / ${maxLives}`">
            <svg
              v-for="n in maxLives"
              :key="n"
              class="w-[15px] h-[14px]"
              viewBox="0 0 12 11"
              fill="none"
              aria-hidden="true"
            >
              <path
                d="M2 0h2v1h1v1h2V1h1V0h2v1h1v1h1v3h-1v1h-1v1H9v1H8v1H7v1H5V9H4V8H3V7H2V6H1V5H0V2h1V1h1V0z"
                :fill="n <= lives ? '#BE3144' : 'none'"
                :stroke="n <= lives ? '#BE3144' : '#9CA3AF'"
                stroke-width="1"
              />
            </svg>
          </div>
        </div>

        <div class="flex items-center gap-1.5">
          <button
            type="button"
            :aria-label="gameStatus === 'paused' ? '继续游戏' : '暂停游戏'"
            :title="gameStatus === 'paused' ? '继续' : '暂停'"
            class="h-8 w-8 rounded-lg flex items-center justify-center text-[#3F3F46] hover:text-[#171717] hover:bg-white/80 transition cursor-pointer"
            @click="togglePause"
          >
            <svg v-if="gameStatus === 'paused'" class="w-4 h-4" viewBox="0 0 24 24" fill="currentColor">
              <path d="M8 5v14l11-7z" />
            </svg>
            <svg v-else class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <rect x="6" y="5" width="3.5" height="14" rx="1" />
              <rect x="14.5" y="5" width="3.5" height="14" rx="1" />
            </svg>
          </button>

          <button
            type="button"
            aria-label="退出 Breakout 小游戏"
            title="退出游戏"
            class="h-8 w-8 rounded-lg flex items-center justify-center text-[#3F3F46] hover:text-[#171717] hover:bg-white/80 transition cursor-pointer"
            @click="exitBreakout"
          >
            <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <path stroke-linecap="round" stroke-linejoin="round" d="M6 6l12 12M18 6L6 18" />
            </svg>
          </button>
        </div>
      </div>

      <!-- Breakout Transparent Canvas Overlay -->
      <canvas
        v-show="gameActive"
        ref="canvasEl"
        class="pointer-events-none absolute inset-0 z-20"
      />

      <!-- Idle Trigger: "Breakout - 点击开始" + 8 Agent Avatars Row -->
      <div
        class="mb-4 flex flex-col items-center transition-all duration-300"
        :class="gameActive ? 'h-[150px] opacity-0 pointer-events-none' : 'opacity-100'"
      >
        <button
          type="button"
          class="group flex flex-col items-center gap-2.5 focus:outline-none cursor-pointer"
          @click="startBreakout"
        >
          <span class="text-[12.5px] font-medium text-[#71717A] group-hover:text-[#2563EB] transition">
            Breakout - 点击开始
          </span>

          <div class="flex items-center justify-center -space-x-2.5">
            <ShimmerImage
              v-for="(src, idx) in GAME_AVATARS"
              :key="idx"
              :src="src"
              :alt="`智能体头像 ${idx + 1}`"
              loading="eager"
              :draggable="false"
              wrapper-class="relative w-11 h-11 sm:w-12 sm:h-12 rounded-full ring-2 ring-white shadow-xs overflow-hidden transition-transform duration-200 group-hover:-translate-y-1 shrink-0"
              img-class="w-full h-full object-cover"
              :style="{ transitionDelay: `${idx * 18}ms` }"
            />
          </div>
        </button>
      </div>

      <!-- Breakable Headline: 你想创建什么游戏? (each character is an individual Breakout brick!) -->
      <h1
        class="relative z-10 text-[30px] sm:text-[40px] font-bold tracking-[-0.025em] text-center leading-[1.25] mb-8 transition-colors duration-300"
        :class="gameActive ? 'text-[#5F6368]' : 'text-[#171717]'"
      >
        <span
          v-for="(ch, idx) in TITLE_CHARS"
          :key="idx"
          :ref="(el) => setCharSpanRef(el, idx)"
          class="inline-block transition-all duration-200"
          :class="
            charAlive[idx]
              ? 'opacity-100 scale-100'
              : 'opacity-0 scale-50 pointer-events-none'
          "
        >
          {{ ch }}
        </span>
      </h1>

      <!-- Win / Game Over / Paused Floating Action Banner -->
      <div
        v-if="gameActive && gameStatus !== 'playing'"
        class="relative z-30 mb-4 inline-flex items-center gap-3 rounded-full bg-white/95 backdrop-blur-sm border border-[#E4E4E7] shadow-[0_8px_28px_rgba(0,0,0,0.08)] px-4 py-2"
      >
        <span class="text-[13.5px] font-semibold text-[#171717]">
          <template v-if="gameStatus === 'won'">🎉 全部消除！满分 {{ score }} / {{ totalTargets }}</template>
          <template v-else-if="gameStatus === 'lost'">游戏结束 · 评分 {{ score }} / {{ totalTargets }}</template>
          <template v-else>已暂停 · 评分 {{ score }} / {{ totalTargets }}</template>
        </span>

        <button
          v-if="gameStatus === 'paused'"
          type="button"
          class="px-3 py-1 rounded-full bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-[12.5px] font-medium transition cursor-pointer"
          @click="togglePause"
        >
          继续
        </button>
        <button
          v-else
          type="button"
          class="px-3 py-1 rounded-full bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-[12.5px] font-medium transition cursor-pointer"
          @click="startBreakout"
        >
          再来一局
        </button>

        <button
          type="button"
          class="px-2.5 py-1 rounded-full bg-[#F4F4F5] hover:bg-[#E4E4E7] text-[#3F3F46] text-[12.5px] font-medium transition cursor-pointer"
          @click="exitBreakout"
        >
          返回
        </button>
      </div>

      <!-- Game Prompt Composer Card (paddle glides right along its top edge during Breakout!) -->
      <div ref="composerCardEl" class="relative z-30 w-full max-w-[740px] mx-auto select-text">
        <form
          class="rounded-[22px] bg-white border border-[#E6E6EA] shadow-[0_6px_28px_rgba(0,0,0,0.035)] focus-within:border-[#CFCFD8] focus-within:shadow-[0_10px_34px_rgba(0,0,0,0.06)] transition"
          @submit.prevent="submit"
        >
          <div class="px-5 pt-4 pb-2">
            <textarea
              ref="textareaEl"
              v-model="prompt"
              rows="3"
              aria-label="描述你想构建的游戏"
              class="w-full resize-none bg-transparent text-[15px] leading-[1.6] text-[#171717] placeholder:text-[#9CA3AF] focus:outline-none min-h-[82px]"
              placeholder="描述你想构建的游戏，或浏览下方的游戏示例"
              @keydown="onPromptKeydown"
            />

            <!-- Optional Project Name Row -->
            <div
              v-if="showNameRow"
              class="mt-1 mb-2 flex items-center gap-2 rounded-xl bg-[#FAFAFA] border border-[#EBEBEF] px-3 py-1.5"
            >
              <span class="text-[12px] text-[#71717A] shrink-0">游戏名称</span>
              <input
                v-model="projectName"
                type="text"
                maxlength="40"
                placeholder="可选，留空自动取首句"
                aria-label="游戏名称"
                class="flex-1 min-w-0 bg-transparent text-[13px] text-[#171717] placeholder:text-[#A1A1AA] focus:outline-none"
              />
              <button
                type="button"
                class="text-[12px] text-[#8E8E93] hover:text-[#171717]"
                @click="showNameRow = false"
              >
                收起
              </button>
            </div>
          </div>

          <div class="flex items-center justify-between gap-2 px-4 pb-3.5 pt-1">
            <!-- Left controls: + & active 🎮 游戏 badge -->
            <div class="flex items-center gap-2 min-w-0">
              <button
                type="button"
                :aria-label="showNameRow ? '隐藏游戏名称设置' : '添加游戏名称'"
                title="自定义游戏名称"
                class="h-8 w-8 rounded-full flex items-center justify-center text-[#52525B] hover:text-[#171717] hover:bg-[#F4F4F5] transition shrink-0"
                @click="showNameRow = !showNameRow"
              >
                <svg class="w-[18px] h-[18px]" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9">
                  <path stroke-linecap="round" stroke-linejoin="round" d="M12 5v14M5 12h14" />
                </svg>
              </button>

              <button
                type="button"
                aria-label="退出游戏模式并返回首页"
                title="退出游戏专区，返回首页"
                class="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg bg-[#EEF2FF] border border-[#BFDBFE] hover:bg-[#E0E7FF] text-[#2563EB] text-[13px] font-medium transition whitespace-nowrap shrink-0 cursor-pointer"
                @click="emit('exitGames')"
              >
                <svg class="w-4 h-4 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
                  <path stroke-linecap="round" stroke-linejoin="round" d="M6 12h4M8 10v4M15.5 11.5h.01M17.5 13.5h.01M6.5 6h11A4.5 4.5 0 0122 10.5v3a4.5 4.5 0 01-4.5 4.5h-1.6a2 2 0 01-1.5-.68l-1.05-1.2a1.8 1.8 0 00-2.7 0l-1.05 1.2a2 2 0 01-1.5.68H6.5A4.5 4.5 0 012 13.5v-3A4.5 4.5 0 016.5 6z" />
                </svg>
                <span>游戏</span>
                <svg class="w-3 h-3 opacity-70 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" aria-hidden="true">
                  <path stroke-linecap="round" stroke-linejoin="round" d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </div>

            <!-- Right controls: model selector + circular ↑ send -->
            <div class="flex items-center gap-2 shrink-0">
              <select
                v-if="models.length > 0 && !(byok.configured && byok.config?.model)"
                v-model="model"
                aria-label="选择模型"
                class="hidden sm:block h-8 max-w-[140px] truncate rounded-lg bg-transparent px-2 text-[13px] text-[#52525B] hover:bg-[#F4F4F5] hover:text-[#171717] focus:outline-none transition cursor-pointer"
              >
                <option v-for="m in models" :key="m" :value="m">{{ m }}</option>
              </select>

              <button
                type="submit"
                aria-label="开始创建游戏"
                :disabled="!prompt.trim() || submitting"
                class="h-9 w-9 rounded-full flex items-center justify-center transition shrink-0"
                :class="
                  prompt.trim() && !submitting
                    ? 'bg-[#171717] text-white hover:bg-[#27272A] cursor-pointer shadow-sm'
                    : 'bg-[#C4C4C8] text-white cursor-not-allowed'
                "
              >
                <svg v-if="!submitting" class="w-[18px] h-[18px]" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2">
                  <path stroke-linecap="round" stroke-linejoin="round" d="M12 19V5M5 12l7-7 7 7" />
                </svg>
                <svg v-else class="w-4 h-4 animate-spin" viewBox="0 0 24 24" fill="none">
                  <circle class="opacity-30" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="3" />
                  <path class="opacity-90" fill="currentColor" d="M4 12a8 8 0 018-8v3a5 5 0 00-5 5H4z" />
                </svg>
              </button>
            </div>
          </div>
        </form>

        <div
          v-if="error"
          role="alert"
          class="mt-3 rounded-xl bg-[#FEF2F2] border border-[#FECACA] px-4 py-2.5 text-[13px] text-[#B91C1C]"
        >
          {{ error }}
        </div>
      </div>
    </section>

    <!-- Game Examples Gallery Section (游戏示例 — no 发现/项目/模板 tabs) -->
    <section class="relative z-10 shrink-0 w-full max-w-[1160px] mx-auto px-4 sm:px-8 pt-4 pb-16">
      <h2 class="text-[18px] font-semibold tracking-[-0.015em] text-[#171717] mb-4">
        游戏示例
      </h2>

      <!-- Category Filter Tabs -->
      <div class="flex flex-wrap items-center gap-2 mb-6" role="tablist" aria-label="游戏分类筛选">
        <button
          v-for="cat in GAME_CATEGORIES"
          :key="cat"
          type="button"
          role="tab"
          :aria-selected="selectedCategory === cat"
          class="px-3.5 py-1.5 rounded-full text-[13px] transition whitespace-nowrap cursor-pointer"
          :class="
            selectedCategory === cat
              ? 'bg-[#EBEBEF] text-[#171717] font-medium'
              : 'text-[#71717A] hover:text-[#171717] hover:bg-white/80'
          "
          @click="selectedCategory = cat"
        >
          {{ cat }}
        </button>
      </div>

      <!-- Empty Category Fallback -->
      <div
        v-if="filteredExamples.length === 0"
        class="rounded-2xl border border-dashed border-[#E4E4E7] bg-white/80 px-6 py-12 text-center"
      >
        <p class="text-[14px] text-[#52525B]">当前分类暂无预置示例，可直接在上方输入框描述你的创意。</p>
        <button
          type="button"
          class="mt-3 px-4 py-1.5 rounded-full bg-[#171717] text-white text-[13px] font-medium hover:bg-[#27272A] transition"
          @click="selectedCategory = '全部'"
        >
          查看全部示例
        </button>
      </div>

      <!-- 4-Column Game Showcase Grid (Title on top + vibrant 16:10 artwork below) -->
      <div v-else class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
        <button
          v-for="ex in filteredExamples"
          :key="ex.id"
          type="button"
          class="group text-left rounded-[18px] border border-[#EAEAEE] bg-white p-3.5 hover:border-[#CFCFD8] shadow-[0_1px_3px_rgba(0,0,0,0.02)] hover:shadow-[0_10px_28px_rgba(0,0,0,0.06)] transition flex flex-col cursor-pointer"
          @click="selectExample(ex)"
        >
          <div class="text-[14px] font-semibold text-[#171717] truncate mb-3 group-hover:text-[#2563EB] transition">
            {{ ex.title }}
          </div>
          <div class="aspect-[16/10] w-full rounded-[12px] overflow-hidden bg-[#18181B]">
            <ShimmerImage
              :src="ex.coverImage"
              :alt="ex.title"
              :dark="true"
              loading="lazy"
              img-class="w-full h-full object-cover group-hover:scale-[1.04]"
            />
          </div>
        </button>
      </div>
    </section>
  </div>
</template>
