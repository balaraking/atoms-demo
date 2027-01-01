import { defineStore } from "pinia";

import type { AguiFrame, Mode, PreviewError } from "../types";

export interface TurnEscalation {
  from: Mode;
  to: Mode;
  reason: string;
}

export interface ChatMessage {
  id: string;
  agent: string; // mike / emma / bob / alex / ""（未知按默认角色）
  text: string;
  done: boolean;
  /** 所属轮次（1 起；RUN_STARTED 自增）——聊天分组不能按下标配对（评审 I4） */
  turn: number;
}

export interface ReasoningBlock {
  id: string;
  turn: number;
  agent?: string;
  text: string;
  done: boolean;
  startedMs: number | null;
  endedMs: number | null;
}

/** 对话时间线的一项：一段思考、一句说明，或紧随其后的一组操作（工具调用/子代理阶段） */
export type ActivityItem =
  | {
      key: number;
      turn: number;
      kind: "text";
      messageId: string;
      epochMs: number | null;
    }
  | {
      key: number;
      turn: number;
      kind: "steps";
      eventKeys: number[];
      epochMs: number | null;
    }
  | {
      key: number;
      turn: number;
      kind: "reasoning";
      reasoningId: string;
      epochMs: number | null;
    };

/** 这批帧里是否有"真的开跑"的 RUN_STARTED（预检拒绝只有单帧 RUN_ERROR，不会落库） */
export function didTurnStart(frames: AguiFrame[]): boolean {
  return frames.some((f) => f && f.type === "RUN_STARTED");
}

/** 归一化工作区相对路径（剥离 ./ 前缀，过滤隐藏文件与越界路径） */
export function normalizeWorkspacePath(raw: string): string | null {
  if (typeof raw !== "string") return null;
  let p = raw.trim().replace(/\\/g, "/");
  while (p.startsWith("./")) p = p.slice(2);
  p = p.replace(/^\/+/, "");
  if (!p) return null;
  const parts = p.split("/").filter(Boolean);
  if (parts.length === 0) return null;
  if (parts.some((seg) => seg === ".." || seg.startsWith("."))) return null;
  return parts.join("/");
}

/** 将实时增量变更或服务端完整文件快照合并为有序工作区文件清单 */
export function mergeWorkspaceFiles(
  existing: readonly string[],
  changed: readonly string[],
  snapshot?: readonly string[] | null,
): string[] {
  const source = Array.isArray(snapshot) ? snapshot : [...existing, ...changed];
  const unique = new Set<string>();
  for (const item of source) {
    const norm = normalizeWorkspacePath(item);
    if (norm) unique.add(norm);
  }
  return [...unique].sort();
}

export interface TerminalEvent {
  key: number;
  kind: "tool" | "tool_result" | "stage" | "cage" | "run" | "stat" | "error";
  agent?: string;
  label: string;
  detail?: string;
  tone?: "normal" | "muted" | "error";
  toolCallId?: string;
  /** 原始工具名（Write / Read / …）：时间线据此显示"写入文件 / 读取文件" */
  toolName?: string;
  /** 工具调用状态：结果帧到达前 running，之后 ok / error */
  status?: "running" | "ok" | "error";
  /** 失败原因（status === "error"） */
  error?: string;
  /** 任务指派目标角色（Agent 工具或 SUBAGENT_STARTED） */
  handoffTo?: string;
  /** 任务指派发起角色（通常为 mike） */
  handoffFrom?: string;
  /** 任务指派摘要 */
  handoffTask?: string;
  /** 是否出现在对话时间线里（false = 只进"运行日志"面板） */
  inTimeline: boolean;
  /** 所属轮次（RUN_STARTED 自增） */
  turn: number;
  /** 显示用时刻 */
  time: string;
  /** 事件发生的原始时间（AG-UI 帧 timestamp，整数 epoch 毫秒）；回放时据此显示 */
  epochMs: number | null;
}

export interface TurnStats {
  durationMs: number | null;
  tokens: number | null;
  costUsd: number | null;
  versionSeq: number | null;
}

type TermInput = Omit<TerminalEvent, "key" | "time" | "epochMs" | "inTimeline" | "turn"> & {
  inTimeline?: boolean;
};

function clockTime(d: Date): string {
  return d.toLocaleTimeString("zh-CN", { hour12: false });
}

function now(): string {
  return clockTime(new Date());
}

/** 终端里工具结果的显示上限（"File created successfully at: …" 之类很长） */
const TOOL_RESULT_DETAIL_MAX = 120;

/** 从工具入参 JSON 中提取最有信息量的目标字段（如 file_path） */
function extractToolDetail(raw: unknown): string {
  if (typeof raw !== "string" || !raw.trim()) return "";
  try {
    const input = JSON.parse(raw);
    if (!input || typeof input !== "object") return "";
    const preferred = ["file_path", "path", "pattern", "subagent_type", "url", "query"];
    for (const k of preferred) {
      const v = (input as Record<string, unknown>)[k];
      if (typeof v === "string" && v.trim()) {
        return v.trim().slice(0, TOOL_RESULT_DETAIL_MAX);
      }
    }
    const first = Object.values(input as Record<string, unknown>).find(
      (v) => typeof v === "string" && v.trim().length > 0 && v.length < 200,
    );
    if (typeof first === "string") {
      return first.trim().slice(0, TOOL_RESULT_DETAIL_MAX);
    }
  } catch {
    /* 非完整 JSON 增量：忽略 */
  }
  return "";
}

/** 从 Agent/Task 工具入参 JSON 中提取委派目标与简短任务摘要 */
function extractHandoffFields(raw: unknown): { to?: string; task?: string } {
  if (typeof raw !== "string" || !raw.trim()) return {};
  try {
    const input = JSON.parse(raw);
    if (!input || typeof input !== "object") return {};
    const rec = input as Record<string, unknown>;
    const to = typeof rec.subagent_type === "string" && rec.subagent_type.trim()
      ? rec.subagent_type.trim().toLowerCase()
      : undefined;
    const rawTask =
      (typeof rec.description === "string" && rec.description.trim()) ||
      (typeof rec.prompt === "string" && rec.prompt.trim()) ||
      "";
    const task = rawTask ? rawTask.replace(/\s+/g, " ").trim().slice(0, 120) : undefined;
    return { to, task };
  } catch {
    return {};
  }
}

function isModeValue(v: unknown): v is Mode {
  return v === "engineer" || v === "team" || v === "slides";
}

/** 计费当量（与后端 db.tokens_of 同口径）：input×1 + output×5 + cache-read×0.1 + cache-creation×1.25 */
function tokensOf(usage: Record<string, any> | null | undefined): number | null {
  if (!usage || typeof usage !== "object") return null;
  const weights: [string, number][] = [
    ["input_tokens", 1],
    ["output_tokens", 5],
    ["cache_read_input_tokens", 0.1],
    ["cache_creation_input_tokens", 1.25],
  ];
  let total = 0;
  let found = false;
  for (const [k, w] of weights) {
    if (typeof usage[k] === "number") {
      total += usage[k] * w;
      found = true;
    }
  }
  return found ? Math.round(total) : null;
}

/**
 * AG-UI 事件分发器：实时流与历史回放共用同一 dispatch()——
 * 刷新页面后把 events_json 帧重放进来，Chat/Terminal 状态完整还原。
 */
export const useAguiStore = defineStore("agui", {
  state: () => ({
    messages: [] as ChatMessage[],
    terminalEvents: [] as TerminalEvent[],
    /** 单一时间线：按发生顺序交错"思考""说了什么"与"做了什么" */
    activity: [] as ActivityItem[],
    /** 分段思考记录：每次思考独立保存并按轮次/顺序挂入时间线 */
    reasonings: [] as ReasoningBlock[],
    reasoningText: "",
    reasoningActive: false,
    filesChanged: [] as string[],
    /** 服务端在写文件完成后下发的权威工作区文件快照（null 表示尚未下发） */
    workspaceFiles: null as string[] | null,
    /** 每次收到 files.changed 时自增，供编辑器与预览实时感知 */
    filesRevision: 0,
    runActive: false,
    errors: [] as PreviewError[],
    collectErrors: false, // run.active 期间静音（生成中途模块 404 是常态）
    turnStats: null as TurnStats | null,
    lastRunError: null as string | null,
    /** 已开始的轮数（RUN_STARTED 自增；reset 归零） */
    turnCount: 0,
    /** 每轮实际执行的模式（含复杂问题自动升级后的 team 模式） */
    turnModes: {} as Record<number, Mode>,
    /** 每轮自动切换模式的提示元数据 */
    turnEscalations: {} as Record<number, TurnEscalation>,
    /** subagentRunId -> 角色名（SUBAGENT_FINISHED 缺 name 时查它） */
    _subagents: {} as Record<string, string>,
    /** 每次自增都请求预览整体重载（回滚、手改保存后由工作台触发） */
    previewNonce: 0,
    _seq: 0,
  }),
  actions: {
    requestPreviewReload() {
      this.previewNonce++;
    },
    reset() {
      this.messages = [];
      this.terminalEvents = [];
      this.activity = [];
      this.reasonings = [];
      this.reasoningText = "";
      this.reasoningActive = false;
      this.filesChanged = [];
      this.workspaceFiles = null;
      this.filesRevision = 0;
      this.runActive = false;
      this.errors = [];
      this.collectErrors = false;
      this.turnStats = null;
      this.turnCount = 0;
      this.turnModes = {};
      this.turnEscalations = {};
      this._subagents = {};
      // 注意：不清 lastRunError —— loadDetail 的 reset 不能吞掉"失败发送"的报错
      // （预检拒绝/网络错误不会落库，回放里也没有；评审 I3）。下一次 RUN_STARTED 才清。
    },
    _term(e: TermInput, frame?: AguiFrame): TerminalEvent {
      // 用帧自带的原始时间（整数 epoch 毫秒）：回放历史时显示事件发生的时刻，而非回放时刻
      const epochMs = typeof frame?.timestamp === "number" ? frame.timestamp : null;
      const ev: TerminalEvent = {
        ...e,
        key: ++this._seq,
        epochMs,
        time: epochMs !== null ? clockTime(new Date(epochMs)) : now(),
        inTimeline: e.inTimeline ?? (e.kind === "tool" || e.kind === "stage" || e.kind === "cage"),
        turn: this.turnCount,
      };
      this.terminalEvents.push(ev);
      // 工具调用/阶段/拦截进入对话时间线：连续的并成一组（同一句话后面触发的多个操作）
      if (ev.inTimeline) {
        const last = this.activity[this.activity.length - 1];
        if (last && last.kind === "steps" && last.turn === ev.turn) {
          last.eventKeys.push(ev.key);
        } else {
          this.activity.push({
            key: ev.key,
            turn: ev.turn,
            kind: "steps",
            eventKeys: [ev.key],
            epochMs,
          });
        }
      }
      return ev;
    },
    _pushText(messageId: string, frame?: AguiFrame) {
      const epochMs = typeof frame?.timestamp === "number" ? frame.timestamp : null;
      this.activity.push({ key: ++this._seq, turn: this.turnCount, kind: "text", messageId, epochMs });
    },
    _openReasoning(frame?: AguiFrame): ReasoningBlock {
      const epochMs = typeof frame?.timestamp === "number" ? frame.timestamp : null;
      const rawId = typeof frame?.messageId === "string" && frame.messageId ? frame.messageId : "";
      const agent = typeof frame?.agent === "string" && frame.agent.trim() ? frame.agent.trim() : undefined;
      if (rawId) {
        const existing = this.reasonings.find((r) => r.id === rawId);
        if (existing) {
          if (agent && !existing.agent) existing.agent = agent;
          return existing;
        }
      }
      const last = this.reasonings[this.reasonings.length - 1];
      if (last && !last.done && last.turn === this.turnCount && !rawId) {
        if (agent && !last.agent) last.agent = agent;
        return last;
      }
      const id = rawId || `r-${++this._seq}`;
      const block: ReasoningBlock = {
        id,
        turn: this.turnCount,
        agent,
        text: "",
        done: false,
        startedMs: epochMs,
        endedMs: null,
      };
      this.reasonings.push(block);
      this.activity.push({
        key: ++this._seq,
        turn: this.turnCount,
        kind: "reasoning",
        reasoningId: id,
        epochMs,
      });
      return block;
    },
    _closeOpenReasoning(frame?: AguiFrame) {
      const epochMs = typeof frame?.timestamp === "number" ? frame.timestamp : null;
      for (let i = this.reasonings.length - 1; i >= 0; i--) {
        const r = this.reasonings[i];
        if (!r.done) {
          r.done = true;
          if (r.endedMs === null) r.endedMs = epochMs;
        }
      }
      this.reasoningActive = false;
    },
    _settleTurnInFlight(failed: boolean, frame?: AguiFrame) {
      this._closeOpenReasoning(frame);
      for (const m of this.messages) {
        if (m.turn === this.turnCount && !m.done) {
          m.done = true;
        }
      }
      for (const ev of this.terminalEvents) {
        if (
          ev.turn === this.turnCount &&
          (ev.kind === "tool" || ev.kind === "stage") &&
          ev.status === "running"
        ) {
          ev.status = failed ? "error" : "ok";
          if (failed) {
            ev.tone = "error";
          }
        }
      }
    },
    /** 预览错误上报（PreviewPane 调用；runActive 期间静音不收集） */
    reportPreviewError(err: PreviewError) {
      if (!this.collectErrors) return;
      const dup = this.errors.some(
        (existing) =>
          existing.message === err.message &&
          existing.file === err.file &&
          existing.line === err.line,
      );
      if (dup) return;
      this.errors.push(err);
    },
    enableErrorCollection() {
      if (!this.runActive) {
        this.collectErrors = true;
      }
    },
    clearErrors() {
      this.errors = [];
    },
    /** 开始新的一轮前重置轮内状态（保留历史消息与终端事件） */
    beginTurn() {
      this.filesChanged = [];
      this.errors = [];
      this.collectErrors = false;
      this.turnStats = null;
      this.lastRunError = null;
      this.reasoningText = "";
      this.reasoningActive = false;
    },
    dispatch(frame: AguiFrame) {
      const term = (e: TermInput): void => {
        this._term(e, frame);
      };
      switch (frame.type) {
        case "RUN_STARTED": {
          this.runActive = true;
          this.turnCount += 1;
          this.beginTurn();
          const mode = frame.mode || "";
          const model = frame.model || "";
          if (isModeValue(mode)) {
            this.turnModes[this.turnCount] = mode;
          }
          if (isModeValue(frame.escalatedFrom)) {
            this.turnEscalations[this.turnCount] = {
              from: frame.escalatedFrom,
              to: isModeValue(mode) ? mode : "team",
              reason:
                typeof frame.escalateReason === "string" && frame.escalateReason.trim()
                  ? frame.escalateReason.trim()
                  : "任务较复杂，已自动切换为团队模式",
            };
          }
          term({
            kind: "run",
            label: `任务开始 ${mode}${model ? " · " + model : ""}`,
            tone: "muted",
          });
          break;
        }
        case "RUN_FINISHED": {
          this.runActive = false;
          this._settleTurnInFlight(false, frame);
          const r = frame.result || {};
          this.turnStats = {
            durationMs: r.duration_ms ?? null,
            tokens: tokensOf(r.usage),
            costUsd: typeof r.cost_usd === "number" ? r.cost_usd : null,
            versionSeq: r.version_seq ?? null,
          };
          term({
            kind: "stat",
            label: `任务完成${r.version_seq ? " · v" + r.version_seq : ""}${
              this.turnStats.tokens != null ? " · " + this.turnStats.tokens.toLocaleString() + " tokens" : ""
            }${this.turnStats.durationMs != null ? " · " + (this.turnStats.durationMs / 1000).toFixed(1) + "s" : ""}`,
            tone: "muted",
          });
          // 结束后开启错误收集（预览刷新完成后由 PreviewPane 读取）
          this.collectErrors = true;
          break;
        }
        case "RUN_ERROR": {
          this.runActive = false;
          this._settleTurnInFlight(true, frame);
          this.lastRunError = frame.message || "执行失败";
          term({ kind: "error", label: `✗ ${frame.message || "执行失败"}`, tone: "error" });
          break;
        }
        case "TEXT_MESSAGE_START": {
          this._closeOpenReasoning(frame);
          // 同一 messageId 的重复 START（旧后端数据的空文本块）不得多出一条空消息
          if (this.messages.some((m) => m.id === frame.messageId)) {
            break;
          }
          this._pushText(frame.messageId, frame);
          this.messages.push({
            id: frame.messageId,
            agent: frame.agent || "",
            text: "",
            done: false,
            turn: this.turnCount,
          });
          break;
        }
        case "TEXT_MESSAGE_CONTENT": {
          this._closeOpenReasoning(frame);
          // 服务端会合成 START；若流里缺失（重连/乱序），懒建消息而不是丢字
          let msg = this.messages.find((m) => m.id === frame.messageId);
          if (!msg) {
            this._pushText(frame.messageId, frame);
            this.messages.push({
              id: frame.messageId,
              agent: frame.agent || "",
              text: "",
              done: false,
              turn: this.turnCount,
            });
            msg = this.messages[this.messages.length - 1];
          }
          msg.text += frame.delta || "";
          break;
        }
        case "TEXT_MESSAGE_END": {
          const msg = this.messages.find((m) => m.id === frame.messageId);
          if (msg) msg.done = true;
          break;
        }
        case "REASONING_START":
        case "REASONING_MESSAGE_START": {
          const isNew =
            !frame.messageId || !this.reasonings.some((r) => r.id === frame.messageId);
          if (isNew && this.reasoningText && !this.reasoningText.endsWith("\n")) {
            this.reasoningText += "\n\n";
          }
          this._openReasoning(frame);
          this.reasoningActive = true;
          break;
        }
        case "REASONING_MESSAGE_CONTENT": {
          const delta = typeof frame.delta === "string" ? frame.delta : "";
          if (!delta) break;
          const block = this._openReasoning(frame);
          block.text += delta;
          this.reasoningText += delta;
          this.reasoningActive = true;
          break;
        }
        case "REASONING_MESSAGE_END":
        case "REASONING_END": {
          const rawId = typeof frame.messageId === "string" ? frame.messageId : "";
          const epochMs = typeof frame.timestamp === "number" ? frame.timestamp : null;
          if (rawId) {
            const block = this.reasonings.find((r) => r.id === rawId);
            if (block) {
              block.done = true;
              if (block.endedMs === null) block.endedMs = epochMs;
            }
          } else {
            this._closeOpenReasoning(frame);
          }
          this.reasoningActive = this.reasonings.some((r) => r.turn === this.turnCount && !r.done);
          break;
        }
        case "TOOL_CALL_START": {
          this._closeOpenReasoning(frame);
          const toolName = frame.toolCallName || "tool";
          const detail = extractToolDetail(frame.delta);
          const isHandoffTool = toolName === "Agent" || toolName === "Task";
          const handoff = isHandoffTool ? extractHandoffFields(frame.delta) : {};
          // 流式提前发出的 TOOL_CALL_START 与完整快照去重
          if (frame.toolCallId) {
            const existing = [...this.terminalEvents]
              .reverse()
              .find((e) => e.kind === "tool" && e.toolCallId === frame.toolCallId);
            if (existing) {
              if (detail && !existing.detail) existing.detail = detail;
              if (handoff.to && !existing.handoffTo) existing.handoffTo = handoff.to;
              if (handoff.task && !existing.handoffTask) existing.handoffTask = handoff.task;
              break;
            }
          }
          term({
            kind: "tool",
            agent: frame.agent,
            label: `⚙ ${toolName}`,
            detail,
            toolCallId: frame.toolCallId,
            toolName,
            status: "running",
            tone: "normal",
            handoffTo: handoff.to,
            handoffFrom: isHandoffTool ? frame.agent : undefined,
            handoffTask: handoff.task,
          });
          break;
        }
        case "TOOL_CALL_ARGS": {
          // 编码器把 tool_input JSON 放在 ARGS 帧的 delta 里（评审 I8）——
          // 取首选字符串字段填进对应的终端行，Terminal 与时间线才看得到文件路径
          const ev = [...this.terminalEvents]
            .reverse()
            .find((e) => e.kind === "tool" && e.toolCallId === frame.toolCallId);
          if (ev) {
            const picked = extractToolDetail(frame.delta);
            if (picked) ev.detail = picked;
            if (ev.toolName === "Agent" || ev.toolName === "Task") {
              const handoff = extractHandoffFields(frame.delta);
              if (handoff.to) ev.handoffTo = handoff.to;
              if (handoff.task) ev.handoffTask = handoff.task;
            }
          }
          break;
        }
        case "TOOL_CALL_RESULT": {
          // 结果回填到对应的工具行：失败的调用必须在时间线上标出来，而不是
          // 看起来像一次正常的 Write（输入被截断的调用就是这样失败的）
          const call = [...this.terminalEvents]
            .reverse()
            .find((e) => e.kind === "tool" && e.toolCallId === frame.toolCallId && e.status === "running");
          if (call) {
            call.status = frame.isError ? "error" : "ok";
            if (frame.isError) {
              call.error = typeof frame.content === "string" ? frame.content.slice(0, 200) : "";
              call.tone = "error";
            }
          }
          term({
            inTimeline: false,
            kind: "tool_result",
            label: frame.isError ? "✗ 工具执行失败" : "✓ 完成",
            detail: typeof frame.content === "string" ? frame.content.slice(0, TOOL_RESULT_DETAIL_MAX) : "",
            tone: frame.isError ? "error" : "muted",
          });
          break;
        }
        case "SUBAGENT_STARTED": {
          this._closeOpenReasoning(frame);
          if (frame.subagentRunId && frame.name) {
            this._subagents[frame.subagentRunId] = frame.name;
          }
          const toAgent = typeof frame.name === "string" && frame.name ? frame.name.toLowerCase() : undefined;
          const fromAgent =
            typeof frame.fromAgent === "string" && frame.fromAgent ? frame.fromAgent.toLowerCase() : undefined;
          const task = typeof frame.task === "string" && frame.task.trim() ? frame.task.trim() : undefined;
          term({
            kind: "stage",
            agent: frame.name,
            label: `▶ ${frame.name} 开始`,
            detail: task,
            tone: "muted",
            toolCallId: typeof frame.toolCallId === "string" ? frame.toolCallId : undefined,
            status: "running",
            handoffTo: toAgent,
            handoffFrom: fromAgent,
            handoffTask: task,
          });
          break;
        }
        case "SUBAGENT_FINISHED": {
          // AG-UI 模型的 SUBAGENT_FINISHED 没有 name 字段：后端在附加属性里带了 name，
          // 旧数据/缺省时查 STARTED 记下的映射（评审 I8）
          const name = frame.name || this._subagents[frame.subagentRunId] || "";
          const normName = name.toLowerCase();
          const started = [...this.terminalEvents].reverse().find((e) => {
            if (e.kind !== "stage" || e.status !== "running") return false;
            if (frame.toolCallId && e.toolCallId === frame.toolCallId) return true;
            return Boolean(normName && (e.handoffTo === normName || e.agent?.toLowerCase() === normName));
          });
          if (started) {
            started.status = frame.isError ? "error" : "ok";
          }
          term({
            inTimeline: false,
            kind: "stage",
            agent: name || undefined,
            label: name ? `■ ${name} 完成` : "■ 子代理完成",
            tone: "muted",
            toolCallId: typeof frame.toolCallId === "string" ? frame.toolCallId : undefined,
            status: frame.isError ? "error" : "ok",
          });
          break;
        }
        default: {
          if (frame.type === "CUSTOM") {
            if (frame.name === "mode.escalated") {
              const fromMode = isModeValue(frame.value?.from) ? frame.value.from : "engineer";
              const toMode = isModeValue(frame.value?.to) ? frame.value.to : "team";
              const reason =
                typeof frame.value?.reason === "string" && frame.value.reason.trim()
                  ? frame.value.reason.trim()
                  : "任务较复杂，已自动切换为团队模式";
              this.turnModes[this.turnCount] = toMode;
              this.turnEscalations[this.turnCount] = { from: fromMode, to: toMode, reason };
              term({
                inTimeline: false,
                kind: "run",
                label: "⇢ 自动切换团队模式",
                detail: reason,
                tone: "muted",
              });
            } else if (frame.name === "files.changed") {
              const changed: string[] = Array.isArray(frame.value?.changed) ? frame.value.changed : [];
              const snapshot: string[] | null = Array.isArray(frame.value?.files)
                ? frame.value.files
                : null;
              this.filesChanged = changed;
              const nextFiles = mergeWorkspaceFiles(this.workspaceFiles ?? [], changed, snapshot);
              if (snapshot !== null || nextFiles.length > 0) {
                this.workspaceFiles = nextFiles;
              }
              this.filesRevision += 1;
              // 避免同一次 Write 的 tool.started 与 tool.completed 在终端打两条重复日志
              const normalizedChanged = changed
                .map((p) => normalizeWorkspacePath(p) ?? p)
                .filter(Boolean);
              const detailText = normalizedChanged.join(", ");
              const recentFileEv = this.terminalEvents
                .slice(-2)
                .reverse()
                .find((e) => e.label === "📝 文件更新");
              const isDup =
                snapshot !== null &&
                recentFileEv !== undefined &&
                recentFileEv.detail === detailText;
              if (!isDup && detailText) {
                term({ inTimeline: false, kind: "tool", label: "📝 文件更新", detail: detailText, tone: "muted" });
              }
            } else if (frame.name === "cage.denied") {
              term({
                kind: "cage",
                label: `🚫 牢笼拦截 ${frame.value?.tool || ""}`,
                detail: frame.value?.path || "",
                tone: "error",
              });
            } else if (
              frame.name === "usage.updated" ||
              frame.name === "agent.result" ||
              frame.name === "project.title_updated"
            ) {
              // 细粒度用量与标题异步更新（已有专门 UI 处理，不重复进终端）
            }
          }
          break;
        }
      }
    },
    /** 历史回放：assistant 行的 events_json 帧 → 同一 dispatch */
    replayEvents(events: string | null | undefined) {
      if (!events) return;
      let frames: any[] = [];
      try {
        frames = JSON.parse(events);
      } catch {
        return;
      }
      for (const frame of frames) {
        if (frame && typeof frame === "object") {
          this.dispatch(frame);
        }
      }
    },
  },
});
