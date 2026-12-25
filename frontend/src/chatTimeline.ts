import type { UserEntry } from "./chatRows";
import { getAgentDisplayName } from "./data/agents";
import type { ActivityItem, ChatMessage, ReasoningBlock, TerminalEvent } from "./stores/agui";

export type StepIconKind = "write" | "edit" | "read" | "search" | "agent" | "alert" | "tool";

export interface FormattedStep {
  key: number;
  action: string;
  target: string;
  icon: StepIconKind;
  agent?: string;
  status: "running" | "ok" | "error";
  error?: string;
  time: string;
  isError: boolean;
}

export type ProcessNode =
  | {
      kind: "reasoning";
      key: string;
      block: ReasoningBlock;
      durationSec: string | null;
    }
  | {
      kind: "narration";
      key: string;
      message: ChatMessage;
      streaming: boolean;
    }
  | {
      kind: "tool_group";
      key: string;
      steps: FormattedStep[];
    };

export interface TurnTimeline {
  turn: number;
  user?: UserEntry;
  agent: string;
  startedTime: string;
  processNodes: ProcessNode[];
  stepCount: number;
  finalMessages: ChatMessage[];
  hasAssistantContent: boolean;
}

const TOOL_LABELS: Record<string, { action: string; activeVerb: string; icon: StepIconKind }> = {
  Write: { action: "写入文件", activeVerb: "正在写入", icon: "write" },
  Edit: { action: "修改文件", activeVerb: "正在修改", icon: "edit" },
  MultiEdit: { action: "修改文件", activeVerb: "正在修改", icon: "edit" },
  Read: { action: "读取文件", activeVerb: "正在读取", icon: "read" },
  Glob: { action: "查找文件", activeVerb: "正在查找", icon: "search" },
  Grep: { action: "搜索内容", activeVerb: "正在搜索", icon: "search" },
  Agent: { action: "委派成员", activeVerb: "正在协作", icon: "agent" },
  Task: { action: "委派成员", activeVerb: "正在协作", icon: "agent" },
};


export function cleanTargetPath(raw: string | undefined): string {
  if (!raw) return "";
  return raw.replace(/^\.\//, "").trim();
}

export function formatShortTime(epochMs: number | null): string {
  if (epochMs === null) return "";
  const d = new Date(epochMs);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString("zh-CN", {
    hour12: false,
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function formatToolStep(ev: TerminalEvent): FormattedStep {
  const isError = ev.status === "error" || ev.tone === "error" || ev.kind === "cage";
  const status: "running" | "ok" | "error" = isError
    ? "error"
    : ev.status === "running"
      ? "running"
      : "ok";

  if (ev.kind === "cage") {
    return {
      key: ev.key,
      action: ev.label.replace(/^🚫\s*/, ""),
      target: cleanTargetPath(ev.detail),
      icon: "alert",
      agent: ev.agent,
      status: "error",
      error: ev.error,
      time: ev.time,
      isError: true,
    };
  }

  if (ev.kind === "stage") {
    const clean = ev.label.replace(/^[▶■]\s*/, "");
    return {
      key: ev.key,
      action: clean,
      target: cleanTargetPath(ev.detail),
      icon: "agent",
      agent: ev.agent,
      status,
      error: ev.error,
      time: ev.time,
      isError,
    };
  }

  const meta = ev.toolName ? TOOL_LABELS[ev.toolName] : undefined;
  const action = meta?.action || ev.label.replace(/^[⚙▶■📝🚫]\s*/, "");
  let target = cleanTargetPath(ev.detail);
  if (ev.toolName === "Agent" || ev.toolName === "Task") {
    const displayName = getAgentDisplayName(target);
    if (displayName) target = displayName;
  }

  return {
    key: ev.key,
    action,
    target,
    icon: meta?.icon || "tool",
    agent: ev.agent,
    status,
    error: ev.error,
    time: ev.time,
    isError,
  };
}

function formatReasoningDuration(block: ReasoningBlock): string | null {
  if (block.startedMs === null || block.endedMs === null) return null;
  const diff = Math.max(0, block.endedMs - block.startedMs);
  if (diff < 500) return null;
  return `${(diff / 1000).toFixed(1)}s`;
}

/**
 * 提取思考文本中最新一条非空有效行，用于折叠态单行微弱预览（避免白框大段倾泻）。
 */
export function summarizeReasoningLine(text: string): string {
  const lines = text.split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i--) {
    const cleaned = lines[i]
      .replace(/^[\s>*#-]+/, "")
      .replace(/^\d+\.\s+/, "")
      .trim();
    if (cleaned) return cleaned;
  }
  return "";
}

/**
 * 将平铺的 messages / terminalEvents / activity / reasonings 组装成按轮次组织的交错时间线：
 * - 每一轮只展示一次角色头（如 Alex | 工程师 22:11）
 * - 过滤掉空白文本块（解决截断产生的闪烁光标/空"复制"气泡）
 * - 最后一个工具步骤之前的内容（思考、单步说明、连续工具组）进入可折叠"已处理 N 步"时间线
 * - 最后一个工具步骤之后的最终总结文本独立呈现在时间线下方，支持完整 Markdown 渲染
 */
export function buildTurnTimelines(input: {
  userEntries: UserEntry[];
  messages: ChatMessage[];
  terminalEvents: TerminalEvent[];
  activity: ActivityItem[];
  reasonings: ReasoningBlock[];
  runActive: boolean;
  defaultAgent: string;
}): TurnTimeline[] {
  const { userEntries, messages, terminalEvents, activity, reasonings, runActive, defaultAgent } = input;

  const msgById = new Map<string, ChatMessage>();
  for (const m of messages) msgById.set(m.id, m);

  const eventByKey = new Map<number, TerminalEvent>();
  for (const e of terminalEvents) eventByKey.set(e.key, e);

  const reasoningById = new Map<string, ReasoningBlock>();
  for (const r of reasonings) reasoningById.set(r.id, r);

  const maxUserTurn = userEntries.reduce((m, e, i) => Math.max(m, e.turn ?? i + 1), 0);
  const maxMsgTurn = messages.reduce((m, x) => Math.max(m, x.turn || 0), 0);
  const maxActTurn = activity.reduce((m, x) => Math.max(m, x.turn || 0), 0);
  const maxTurn = Math.max(maxUserTurn, maxMsgTurn, maxActTurn);

  const turns: TurnTimeline[] = [];

  for (let turn = 1; turn <= maxTurn; turn++) {
    const user = userEntries.find((e, i) => (e.turn ?? i + 1) === turn);
    const turnActivity = activity.filter((a) => a.turn === turn);

    // 兼容：若外部仅传入 messages 未走 activity，则按消息合成
    const effectiveItems: ActivityItem[] =
      turnActivity.length > 0
        ? turnActivity
        : messages
            .filter((m) => m.turn === turn)
            .map((m, idx) => ({
              key: -(turn * 1000 + idx + 1),
              turn,
              kind: "text" as const,
              messageId: m.id,
              epochMs: null,
            }));

    // 过滤空文本块与已结束的空思考块
    type ResolvedItem =
      | { kind: "reasoning"; key: string; block: ReasoningBlock; epochMs: number | null }
      | { kind: "text"; key: string; message: ChatMessage; epochMs: number | null }
      | { kind: "steps"; key: string; events: TerminalEvent[]; epochMs: number | null };

    const resolved: ResolvedItem[] = [];
    for (const item of effectiveItems) {
      if (item.kind === "text") {
        const msg = msgById.get(item.messageId);
        if (!msg) continue;
        // 空文本块（无论已结束还是刚开始尚未收到任何字符）都不渲染空占位气泡
        if (msg.text.trim() === "") continue;
        resolved.push({ kind: "text", key: `msg-${msg.id}`, message: msg, epochMs: item.epochMs });
      } else if (item.kind === "reasoning") {
        const block = reasoningById.get(item.reasoningId);
        if (!block) continue;
        if (block.text.trim() === "" && block.done) continue;
        resolved.push({
          kind: "reasoning",
          key: `rea-${block.id}`,
          block,
          epochMs: item.epochMs ?? block.startedMs,
        });
      } else {
        const evs = item.eventKeys
          .map((k) => eventByKey.get(k))
          .filter((e): e is TerminalEvent => Boolean(e && e.inTimeline));
        if (evs.length === 0) continue;
        resolved.push({ kind: "steps", key: `stp-${item.key}`, events: evs, epochMs: item.epochMs });
      }
    }

    // 定位本轮最后一次工具/阶段调用：之前的是过程步骤，之后的是最终答复
    let lastStepsIdx = -1;
    for (let i = resolved.length - 1; i >= 0; i--) {
      if (resolved[i].kind === "steps") {
        lastStepsIdx = i;
        break;
      }
    }

    const processNodes: ProcessNode[] = [];
    const finalMessages: ChatMessage[] = [];
    let stepCount = 0;

    for (let i = 0; i < resolved.length; i++) {
      const item = resolved[i];
      if (item.kind === "steps") {
        const steps = item.events.map(formatToolStep);
        stepCount += steps.length;
        processNodes.push({ kind: "tool_group", key: item.key, steps });
      } else if (item.kind === "reasoning") {
        processNodes.push({
          kind: "reasoning",
          key: item.key,
          block: item.block,
          durationSec: formatReasoningDuration(item.block),
        });
      } else {
        const isBeforeLastStep = lastStepsIdx >= 0 && i < lastStepsIdx;
        if (isBeforeLastStep) {
          processNodes.push({
            kind: "narration",
            key: item.key,
            message: item.message,
            streaming: !item.message.done && runActive,
          });
        } else {
          finalMessages.push(item.message);
        }
      }
    }

    // 确定该轮主角色头（以本轮首个明确 agent 为准，否则用当前模式默认角色）
    let turnAgent = defaultAgent;
    for (const item of resolved) {
      if (item.kind === "text" && item.message.agent) {
        turnAgent = item.message.agent;
        break;
      }
      if (item.kind === "steps") {
        const withAgent = item.events.find((e) => e.agent);
        if (withAgent?.agent) {
          turnAgent = withAgent.agent;
          break;
        }
      }
    }

    // 该轮开始时刻（HH:MM）
    let startedEpoch: number | null = null;
    for (const item of resolved) {
      if (item.epochMs !== null) {
        startedEpoch = item.epochMs;
        break;
      }
    }
    if (startedEpoch === null) {
      const turnEv = terminalEvents.find((e) => e.turn === turn && e.epochMs !== null);
      if (turnEv) startedEpoch = turnEv.epochMs;
    }

    turns.push({
      turn,
      user,
      agent: turnAgent,
      startedTime: formatShortTime(startedEpoch),
      processNodes,
      stepCount,
      finalMessages,
      hasAssistantContent: processNodes.length > 0 || finalMessages.length > 0,
    });
  }

  return turns;
}

/** 根据当前实时状态生成精确的底部动态提示（不再写死"正在思考"） */
export function describeLiveStatus(input: {
  agentLabel: string;
  turnCount: number;
  terminalEvents: TerminalEvent[];
  messages: ChatMessage[];
  reasoningActive: boolean;
}): string {
  const { agentLabel, turnCount, terminalEvents, messages, reasoningActive } = input;
  const runningTool = [...terminalEvents]
    .reverse()
    .find((e) => e.turn === turnCount && e.kind === "tool" && e.status === "running");

  if (runningTool) {
    const meta = runningTool.toolName ? TOOL_LABELS[runningTool.toolName] : undefined;
    const verb = meta?.activeVerb || "正在执行";
    const target = cleanTargetPath(runningTool.detail);
    return target ? `${agentLabel} ${verb} ${target}` : `${agentLabel} ${verb}…`;
  }

  if (reasoningActive) {
    return `${agentLabel} 正在思考`;
  }

  const streamingMsg = [...messages]
    .reverse()
    .find((m) => m.turn === turnCount && !m.done && m.text.trim().length > 0);
  if (streamingMsg) {
    return `${agentLabel} 正在输出`;
  }

  return `${agentLabel} 正在处理`;
}
