import type { UserEntry } from "./chatRows";
import { getAgentDisplayName } from "./data/agents";
import type {
  ActivityItem,
  ChatMessage,
  ReasoningBlock,
  TerminalEvent,
  TurnEscalation,
} from "./stores/agui";
import type { Mode } from "./types";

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

export interface AgentHandoff {
  key: string;
  toAgent: string;
  task?: string;
  status: "running" | "done" | "error";
  toolCallId?: string;
}

/** 同一轮对话里某位智能体的一次连续发言/操作段（支持团队多人接力对话） */
export interface AgentSegment {
  key: string;
  agent: string;
  startedTime: string;
  processNodes: ProcessNode[];
  stepCount: number;
  messages: ChatMessage[];
  handoffs: AgentHandoff[];
  /** 是否仅包含纯委派步骤（这类段默认折叠步骤，主体直接展示委派话术 + OK 徽章） */
  handoffOnlySteps: boolean;
  /** 本段当前仍有运行中的步骤或流式思考/输出 */
  active: boolean;
}

export interface TurnTimeline {
  turn: number;
  user?: UserEntry;
  agent: string;
  startedTime: string;
  processNodes: ProcessNode[];
  stepCount: number;
  finalMessages: ChatMessage[];
  hasAssistantContent: boolean;
  segments: AgentSegment[];
  mode?: Mode;
  escalation?: TurnEscalation;
}

const TOOL_LABELS: Record<string, { action: string; activeVerb: string; icon: StepIconKind }> = {
  Write: { action: "写入文件", activeVerb: "正在写入", icon: "write" },
  Edit: { action: "修改文件", activeVerb: "正在修改", icon: "edit" },
  MultiEdit: { action: "修改文件", activeVerb: "正在修改", icon: "edit" },
  Read: { action: "读取文件", activeVerb: "正在读取", icon: "read" },
  Glob: { action: "查找文件", activeVerb: "正在查找", icon: "search" },
  Grep: { action: "搜索内容", activeVerb: "正在搜索", icon: "search" },
  Agent: { action: "委派成员", activeVerb: "正在指派", icon: "agent" },
  Task: { action: "委派成员", activeVerb: "正在指派", icon: "agent" },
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
    if (ev.handoffTo) {
      const displayName = getAgentDisplayName(ev.handoffTo) || ev.handoffTo;
      return {
        key: ev.key,
        action: "委派成员",
        target: displayName,
        icon: "agent",
        agent: ev.handoffFrom || ev.agent,
        status,
        error: ev.error,
        time: ev.time,
        isError,
      };
    }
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
    const rawTarget = ev.handoffTo || target;
    const displayName = getAgentDisplayName(rawTarget);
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

function isHandoffEvent(ev: TerminalEvent): boolean {
  if (ev.kind === "stage" && Boolean(ev.handoffTo)) return true;
  if (ev.kind === "tool" && (ev.toolName === "Agent" || ev.toolName === "Task")) return true;
  return false;
}

function extractHandoffTarget(ev: TerminalEvent): string | null {
  if (ev.handoffTo) return ev.handoffTo.toLowerCase();
  if (ev.kind === "tool" && (ev.toolName === "Agent" || ev.toolName === "Task")) {
    const candidate = cleanTargetPath(ev.detail).toLowerCase();
    if (candidate && getAgentDisplayName(candidate)) return candidate;
  }
  return null;
}

function eventOwnerAgent(ev: TerminalEvent, leadAgent: string): string {
  if (isHandoffEvent(ev)) {
    return (ev.handoffFrom || ev.agent || leadAgent).toLowerCase();
  }
  return (ev.agent || leadAgent).toLowerCase();
}

type SegmentItem =
  | { kind: "reasoning"; key: string; block: ReasoningBlock; epochMs: number | null }
  | { kind: "text"; key: string; message: ChatMessage; epochMs: number | null }
  | { kind: "steps"; key: string; events: TerminalEvent[]; epochMs: number | null };

interface RawSegmentBucket {
  agent: string;
  items: SegmentItem[];
  startedEpoch: number | null;
}

function finalizeSegment(
  bucket: RawSegmentBucket,
  turn: number,
  index: number,
  runActive: boolean,
): AgentSegment {
  // 对同一轮/同一段里重复表达同一委派的 Agent tool + SUBAGENT_STARTED 事件去重
  const seenHandoffToolIds = new Set<string>();
  const handoffs: AgentHandoff[] = [];

  const dedupedItems: SegmentItem[] = [];
  for (const item of bucket.items) {
    if (item.kind !== "steps") {
      dedupedItems.push(item);
      continue;
    }
    const keptEvents: TerminalEvent[] = [];
    for (const ev of item.events) {
      if (isHandoffEvent(ev)) {
        const toAgent = extractHandoffTarget(ev);
        const status: "running" | "done" | "error" =
          ev.status === "error" || ev.tone === "error"
            ? "error"
            : ev.status === "running"
              ? "running"
              : "done";

        if (toAgent) {
          const existing = ev.toolCallId
            ? handoffs.find((h) => h.toolCallId === ev.toolCallId)
            : handoffs.find(
                (h) => h.toAgent === toAgent && (h.status === "running" || status === "running"),
              );
          if (existing) {
            if (!existing.task && ev.handoffTask) existing.task = ev.handoffTask;
            if (status === "error") {
              existing.status = "error";
            } else if (status === "done" && existing.status === "running") {
              existing.status = "done";
            } else if (status === "running" && existing.status !== "error") {
              // 若 Agent tool 仍 running 或 stage 仍 running，保持 running 直到双方收束
              existing.status = "running";
            }
          } else {
            handoffs.push({
              key: `ho-${turn}-${index}-${ev.key}`,
              toAgent,
              task: ev.handoffTask || undefined,
              status,
              toolCallId: ev.toolCallId,
            });
          }
        }

        // 若同一 toolCallId 既有 Agent tool 又有 SUBAGENT_STARTED，仅保留一条步骤记录
        if (ev.toolCallId) {
          if (seenHandoffToolIds.has(ev.toolCallId)) {
            continue;
          }
          seenHandoffToolIds.add(ev.toolCallId);
        } else if (
          ev.kind === "stage" &&
          keptEvents.some(
            (prev) =>
              (prev.toolName === "Agent" || prev.toolName === "Task") &&
              extractHandoffTarget(prev) === toAgent,
          )
        ) {
          continue;
        }
      }
      keptEvents.push(ev);
    }
    if (keptEvents.length > 0) {
      dedupedItems.push({ ...item, events: keptEvents });
    }
  }

  // 定位本段最后一次工具/阶段调用
  let lastStepsIdx = -1;
  for (let i = dedupedItems.length - 1; i >= 0; i--) {
    if (dedupedItems[i].kind === "steps") {
      lastStepsIdx = i;
      break;
    }
  }

  const processNodes: ProcessNode[] = [];
  const messages: ChatMessage[] = [];
  let stepCount = 0;

  for (let i = 0; i < dedupedItems.length; i++) {
    const item = dedupedItems[i];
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
        messages.push(item.message);
      }
    }
  }

  // 团队委派场景：Mike 先说出带 `@角色` 的任务交接说明，再紧接着调用 `Agent` 工具。
  // 如果本段包含 handoff 且委派后没有新文本，把紧邻委派前的那句交接说明提升为本段可见正文，
  // 让对话像“Mike 说完任务 @Alex → 下面挂 OK | Alex 徽章 → Alex 紧接着回复”。
  if (handoffs.length > 0 && messages.length === 0) {
    for (let i = processNodes.length - 1; i >= 0; i--) {
      const node = processNodes[i];
      if (node.kind === "narration") {
        messages.push(node.message);
        processNodes.splice(i, 1);
        break;
      }
    }
  }

  const hasRunningStep = processNodes.some(
    (n) =>
      (n.kind === "tool_group" && n.steps.some((s) => s.status === "running")) ||
      (n.kind === "reasoning" && !n.block.done && runActive),
  );
  const hasStreamingMsg = messages.some((m) => !m.done && runActive);
  const hasRunningHandoff = handoffs.some((h) => h.status === "running");

  const handoffOnlySteps =
    handoffs.length > 0 &&
    stepCount > 0 &&
    processNodes.every(
      (n) => n.kind === "tool_group" && n.steps.every((s) => s.icon === "agent"),
    );

  return {
    key: `t${turn}-s${index}-${bucket.agent}`,
    agent: bucket.agent,
    startedTime: formatShortTime(bucket.startedEpoch),
    processNodes,
    stepCount,
    messages,
    handoffs,
    handoffOnlySteps,
    active: runActive && (hasRunningStep || hasStreamingMsg || hasRunningHandoff),
  };
}

/**
 * 将平铺的 messages / terminalEvents / activity / reasonings 组装成按轮次组织的交错时间线：
 * - 单人模式（engineer/slides）：整轮归属同一角色，产出 1 个 segment，保持极简时间线
 * - 团队模式（team 或复杂问题自动升级为 team）：按发言/执行角色自然切分为多段连续对话，
 *   每位成员拥有独立头像头、独立可折叠"已处理 N 步"时间线，以及委派后的 `OK | 角色` 任务交接徽章
 */
export function buildTurnTimelines(input: {
  userEntries: UserEntry[];
  messages: ChatMessage[];
  terminalEvents: TerminalEvent[];
  activity: ActivityItem[];
  reasonings: ReasoningBlock[];
  runActive: boolean;
  defaultAgent: string;
  turnModes?: Record<number, Mode>;
  turnEscalations?: Record<number, TurnEscalation>;
}): TurnTimeline[] {
  const {
    userEntries,
    messages,
    terminalEvents,
    activity,
    reasonings,
    runActive,
    defaultAgent,
    turnModes,
    turnEscalations,
  } = input;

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
    const turnMode = turnModes?.[turn];
    const escalation = turnEscalations?.[turn];
    const leadAgent =
      turnMode === "team" ? "mike" : turnMode === "engineer" || turnMode === "slides" ? "alex" : defaultAgent;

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

    // 先过滤空内容，并按角色边界切分为顺序段（AgentSegment）
    const buckets: RawSegmentBucket[] = [];
    const pushIntoBucket = (agent: string, item: SegmentItem, epochMs: number | null) => {
      const normAgent = (agent || leadAgent).toLowerCase();
      const last = buckets[buckets.length - 1];
      if (last && last.agent === normAgent) {
        // 如果同一角色连续推入 steps，合并成一组，保持时间线紧凑
        const prevItem = last.items[last.items.length - 1];
        if (item.kind === "steps" && prevItem && prevItem.kind === "steps") {
          prevItem.events.push(...item.events);
        } else {
          last.items.push(item);
        }
        if (last.startedEpoch === null && epochMs !== null) {
          last.startedEpoch = epochMs;
        }
      } else {
        buckets.push({
          agent: normAgent,
          items: [item],
          startedEpoch: epochMs,
        });
      }
    };

    for (const item of effectiveItems) {
      if (item.kind === "text") {
        const msg = msgById.get(item.messageId);
        if (!msg || msg.text.trim() === "") continue;
        const owner = (msg.agent || leadAgent).toLowerCase();
        pushIntoBucket(
          owner,
          { kind: "text", key: `msg-${msg.id}`, message: msg, epochMs: item.epochMs },
          item.epochMs,
        );
      } else if (item.kind === "reasoning") {
        const block = reasoningById.get(item.reasoningId);
        if (!block || (block.text.trim() === "" && block.done)) continue;
        const activeAgent = buckets[buckets.length - 1]?.agent || leadAgent;
        const owner = (block.agent || activeAgent).toLowerCase();
        const ts = item.epochMs ?? block.startedMs;
        pushIntoBucket(
          owner,
          { kind: "reasoning", key: `rea-${block.id}`, block, epochMs: ts },
          ts,
        );
      } else {
        const evs = item.eventKeys
          .map((k) => eventByKey.get(k))
          .filter((e): e is TerminalEvent => Boolean(e && e.inTimeline));
        if (evs.length === 0) continue;

        // 一组连续工具事件里可能跨不同角色（如 Mike 刚委派完，Emma 立刻开始 Read）
        let runGroup: TerminalEvent[] = [];
        let runOwner = "";
        const flushRunGroup = () => {
          if (runGroup.length === 0) return;
          const firstEpoch = runGroup.find((e) => e.epochMs !== null)?.epochMs ?? item.epochMs;
          pushIntoBucket(
            runOwner,
            {
              kind: "steps",
              key: `stp-${item.key}-${runGroup[0].key}`,
              events: runGroup,
              epochMs: firstEpoch,
            },
            firstEpoch,
          );
          runGroup = [];
        };

        for (const ev of evs) {
          const owner = eventOwnerAgent(ev, leadAgent);
          if (runGroup.length > 0 && owner !== runOwner) {
            flushRunGroup();
          }
          runOwner = owner;
          runGroup.push(ev);
        }
        flushRunGroup();
      }
    }

    const segments = buckets.map((bucket, idx) => finalizeSegment(bucket, turn, idx, runActive));

    // 若段数为 1，复用该段的时间线与最终消息，保持与单人模式 100% 一致；
    // 若为多段协作，汇总全轮统计供顶层进度条与兼容测试使用。
    const singleSeg = segments.length === 1 ? segments[0] : null;
    const processNodes = singleSeg ? singleSeg.processNodes : segments.flatMap((s) => s.processNodes);
    const stepCount = segments.reduce((sum, s) => sum + s.stepCount, 0);
    const finalMessages = singleSeg ? singleSeg.messages : segments.flatMap((s) => s.messages);
    const turnAgent = segments[0]?.agent || leadAgent;

    let startedTime = segments[0]?.startedTime || "";
    if (!startedTime) {
      const turnEv = terminalEvents.find((e) => e.turn === turn && e.epochMs !== null);
      if (turnEv) startedTime = formatShortTime(turnEv.epochMs);
    }

    turns.push({
      turn,
      user,
      agent: turnAgent,
      startedTime,
      processNodes,
      stepCount,
      finalMessages,
      hasAssistantContent: segments.length > 0,
      segments,
      mode: turnMode,
      escalation,
    });
  }

  return turns;
}

/** 根据当前实时状态生成精确的底部动态提示（团队协作时准确展示当前正在工作的成员） */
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
    const actor =
      runningTool.agent && getAgentDisplayName(runningTool.agent)
        ? getAgentDisplayName(runningTool.agent)!
        : agentLabel;
    const meta = runningTool.toolName ? TOOL_LABELS[runningTool.toolName] : undefined;
    const verb = meta?.activeVerb || "正在执行";
    let target = cleanTargetPath(runningTool.detail);
    if (runningTool.toolName === "Agent" || runningTool.toolName === "Task") {
      const targetName = getAgentDisplayName(runningTool.handoffTo || target);
      if (targetName) target = targetName;
    }
    return target ? `${actor} ${verb} ${target}` : `${actor} ${verb}…`;
  }

  const runningStage = [...terminalEvents]
    .reverse()
    .find((e) => e.turn === turnCount && e.kind === "stage" && e.status === "running" && e.handoffTo);
  if (runningStage?.handoffTo) {
    const subLabel = getAgentDisplayName(runningStage.handoffTo) || runningStage.handoffTo;
    return `${subLabel} 正在执行任务…`;
  }

  if (reasoningActive) {
    return `${agentLabel} 正在思考`;
  }

  const streamingMsg = [...messages]
    .reverse()
    .find((m) => m.turn === turnCount && !m.done && m.text.trim().length > 0);
  if (streamingMsg) {
    const actor =
      streamingMsg.agent && getAgentDisplayName(streamingMsg.agent)
        ? getAgentDisplayName(streamingMsg.agent)!
        : agentLabel;
    return `${actor} 正在输出`;
  }

  return `${agentLabel} 正在处理`;
}
