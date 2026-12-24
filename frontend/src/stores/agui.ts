import { defineStore } from "pinia";

import type { AguiFrame, PreviewError } from "../types";

export interface ChatMessage {
  id: string;
  agent: string; // mike / emma / bob / alex / ""（未知按 mike）
  text: string;
  done: boolean;
  /** 所属轮次（1 起；RUN_STARTED 自增）——聊天分组不能按下标配对（评审 I4） */
  turn: number;
}

/** 对话时间线的一项：一句说明，或紧随其后的一组操作（工具调用/子代理阶段） */
export interface ActivityItem {
  key: number;
  turn: number;
  kind: "text" | "steps";
  /** kind === "text"：对应的 ChatMessage.id */
  messageId?: string;
  /** kind === "steps"：TerminalEvent.key 列表（保持发生顺序） */
  eventKeys: number[];
  epochMs: number | null;
}

/** 这批帧里是否有"真的开跑"的 RUN_STARTED（预检拒绝只有单帧 RUN_ERROR，不会落库） */
export function didTurnStart(frames: AguiFrame[]): boolean {
  return frames.some((f) => f && f.type === "RUN_STARTED");
}

export interface TerminalEvent {
  key: number;
  kind: "tool" | "tool_result" | "stage" | "cage" | "run" | "stat" | "error";
  agent?: string;
  label: string;
  detail?: string;
  toolCallId?: string;
  /** 原始工具名（Write / Read / …）：时间线据此显示"写入文件 / 读取文件" */
  toolName?: string;
  /** 工具调用状态：结果帧到达前 running，之后 ok / error */
  status?: "running" | "ok" | "error";
  /** 失败原因（status === "error"） */
  error?: string;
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
    /** 单一时间线：按发生顺序交错"说了什么"与"做了什么" */
    activity: [] as ActivityItem[],
    reasoningText: "",
    reasoningActive: false,
    filesChanged: [] as string[],
    runActive: false,
    errors: [] as PreviewError[],
    collectErrors: false, // run.active 期间静音（生成中途模块 404 是常态）
    turnStats: null as TurnStats | null,
    lastRunError: null as string | null,
    /** 已开始的轮数（RUN_STARTED 自增；reset 归零） */
    turnCount: 0,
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
      this.reasoningText = "";
      this.reasoningActive = false;
      this.filesChanged = [];
      this.runActive = false;
      this.errors = [];
      this.collectErrors = false;
      this.turnStats = null;
      this.turnCount = 0;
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
    /** 预览错误上报（PreviewPane 调用；runActive 期间静音不收集） */
    reportPreviewError(err: PreviewError) {
      if (!this.collectErrors) return;
      this.errors.push(err);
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
          term({
            kind: "run",
            label: `任务开始 ${mode}${model ? " · " + model : ""}`,
            tone: "muted",
          });
          break;
        }
        case "RUN_FINISHED": {
          this.runActive = false;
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
          this.lastRunError = frame.message || "执行失败";
          term({ kind: "error", label: `✗ ${frame.message || "执行失败"}`, tone: "error" });
          break;
        }
        case "TEXT_MESSAGE_START": {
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
          this.reasoningActive = true;
          break;
        }
        case "REASONING_MESSAGE_CONTENT": {
          this.reasoningText += frame.delta || "";
          break;
        }
        case "REASONING_MESSAGE_END":
        case "REASONING_END": {
          this.reasoningActive = false;
          break;
        }
        case "TOOL_CALL_START": {
          let detail = "";
          try {
            const input = JSON.parse(frame.delta || "{}");
            if (typeof input === "object" && input) {
              const first: any = Object.values(input)[0];
              if (typeof first === "string" && first.length < 200) detail = first;
            }
          } catch {
            /* ignore */
          }
          term({
            kind: "tool",
            agent: frame.agent,
            label: `⚙ ${frame.toolCallName || "tool"}`,
            detail,
            toolCallId: frame.toolCallId,
            toolName: frame.toolCallName || "tool",
            status: "running",
            tone: "normal",
          });
          break;
        }
        case "TOOL_CALL_ARGS": {
          // 编码器把 tool_input JSON 放在 ARGS 帧的 delta 里（评审 I8）——
          // 取首选字符串字段填进对应的终端行，Terminal 才看得到文件路径
          const ev = [...this.terminalEvents]
            .reverse()
            .find((e) => e.kind === "tool" && e.toolCallId === frame.toolCallId);
          if (ev && typeof frame.delta === "string") {
            try {
              const input = JSON.parse(frame.delta);
              if (input && typeof input === "object") {
                const preferred = ["file_path", "path", "pattern", "url", "query"];
                let picked = "";
                for (const k of preferred) {
                  if (typeof input[k] === "string" && input[k]) {
                    picked = input[k];
                    break;
                  }
                }
                if (!picked) {
                  const first = Object.values(input).find(
                    (v) => typeof v === "string" && (v as string).length < 200,
                  );
                  if (typeof first === "string") picked = first;
                }
                if (picked) ev.detail = picked.slice(0, TOOL_RESULT_DETAIL_MAX);
              }
            } catch {
              /* 非 JSON 增量：忽略 */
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
          if (frame.subagentRunId && frame.name) {
            this._subagents[frame.subagentRunId] = frame.name;
          }
          term({ kind: "stage", agent: frame.name, label: `▶ ${frame.name} 开始`, tone: "muted" });
          break;
        }
        case "SUBAGENT_FINISHED": {
          // AG-UI 模型的 SUBAGENT_FINISHED 没有 name 字段：后端在附加属性里带了 name，
          // 旧数据/缺省时查 STARTED 记下的映射（评审 I8）
          const name = frame.name || this._subagents[frame.subagentRunId] || "";
          term({
            kind: "stage",
            agent: name || undefined,
            label: name ? `■ ${name} 完成` : "■ 子代理完成",
            tone: "muted",
          });
          break;
        }
        default: {
          if (frame.type === "CUSTOM") {
            if (frame.name === "files.changed") {
              const changed: string[] = frame.value?.changed || [];
              this.filesChanged = changed;
              // 与 Write/Edit 卡片重复：只进运行日志，不进对话时间线
              term({ inTimeline: false, kind: "tool", label: "📝 文件更新", detail: changed.join(", "), tone: "muted" });
            } else if (frame.name === "cage.denied") {
              term({
                kind: "cage",
                label: `🚫 牢笼拦截 ${frame.value?.tool || ""}`,
                detail: frame.value?.path || "",
                tone: "error",
              });
            } else if (frame.name === "usage.updated" || frame.name === "agent.result") {
              // 细粒度用量（RUN_FINISHED 已汇总，这里不重复进终端）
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
