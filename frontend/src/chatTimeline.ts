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
  /** 工具正在执行时的进行态动词（如“正在读取”“正在写入”） */
  activeAction: string;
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
  /** 本段当前仍在活跃执行中（含运行中步骤、流式思考/输出、或子代理步骤间思考空档） */
  active: boolean;
  /** 本段处于活跃态但当前处于步骤间等待/思考空档时的动态提示文案（有运行中工具/流式思考/流式正文时为 null） */
  waitingHint: string | null;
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
  mcp__atoms_sandbox__sandbox_exec: { action: "沙箱执行", activeVerb: "正在沙箱执行", icon: "tool" },
  sandbox_exec: { action: "沙箱执行", activeVerb: "正在沙箱执行", icon: "tool" },
  mcp__atoms_sandbox__sandbox_verify: { action: "交付自检", activeVerb: "正在校验代码与预览", icon: "search" },
  sandbox_verify: { action: "交付自检", activeVerb: "正在校验代码与预览", icon: "search" },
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
    const action = ev.label.replace(/^🚫\s*/, "");
    return {
      key: ev.key,
      action,
      activeAction: action,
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
        activeAction: "正在指派",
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
      activeAction: clean,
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
  const activeAction = meta?.activeVerb || (action.startsWith("正在") ? action : `正在执行 ${action}`);
  let target = cleanTargetPath(ev.detail);
  if (ev.toolName === "Agent" || ev.toolName === "Task") {
    const rawTarget = ev.handoffTo || target;
    const displayName = getAgentDisplayName(rawTarget);
    if (displayName) target = displayName;
  }

  return {
    key: ev.key,
    action,
    activeAction,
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

function hasRunningNonHandoffStep(seg: AgentSegment): boolean {
  return seg.processNodes.some(
    (n) => n.kind === "tool_group" && n.steps.some((s) => s.status === "running" && s.icon !== "agent"),
  );
}

function hasActiveReasoningNode(seg: AgentSegment, isTurnActive: boolean): boolean {
  return isTurnActive && seg.processNodes.some((n) => n.kind === "reasoning" && !n.block.done);
}

function hasStreamingSegmentText(seg: AgentSegment, isTurnActive: boolean): boolean {
  if (!isTurnActive) return false;
  return (
    seg.messages.some((m) => !m.done && m.text.trim().length > 0) ||
    seg.processNodes.some((n) => n.kind === "narration" && n.streaming)
  );
}

function isSegmentIntrinsicallyActive(seg: AgentSegment, isTurnActive: boolean): boolean {
  if (!isTurnActive) return false;
  const hasRunningStep = seg.processNodes.some(
    (n) => n.kind === "tool_group" && n.steps.some((s) => s.status === "running"),
  );
  const hasRunningHandoff = seg.handoffs.some((h) => h.status === "running");
  return (
    hasRunningStep ||
    hasActiveReasoningNode(seg, isTurnActive) ||
    hasStreamingSegmentText(seg, isTurnActive) ||
    hasRunningHandoff
  );
}

function inferInterStepHint(seg: AgentSegment): string {
  for (let i = seg.processNodes.length - 1; i >= 0; i--) {
    const node = seg.processNodes[i];
    if (node.kind === "tool_group" && node.steps.length > 0) {
      const lastStep = node.steps[node.steps.length - 1];
      if (lastStep.icon === "read") return "已读取文件，正在分析并准备下一步";
      if (lastStep.icon === "search") return "已完成检索，正在整理并规划下一步";
      if (lastStep.icon === "write") return "已写入文件，正在继续处理下一步";
      if (lastStep.icon === "edit") return "已修改文件，正在检查并准备下一步";
      break;
    }
  }
  return "正在思考并准备下一步";
}

function hintFromCompletedTool(toolName: string | undefined): string {
  if (toolName === "Read") return "已读取文件，正在分析并准备下一步";
  if (toolName === "Glob" || toolName === "Grep") return "已完成检索，正在整理并规划下一步";
  if (toolName === "Write") return "已写入文件，正在继续处理下一步";
  if (toolName === "Edit" || toolName === "MultiEdit") return "已修改文件，正在检查并准备下一步";
  return "正在思考并准备下一步";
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
  isTurnActive: boolean,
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
              // 若 Agent tool 仍 running 或 stage 仍 running，保持 running 直到对方接手或双方收束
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
          streaming: !item.message.done && isTurnActive,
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

  const handoffOnlySteps =
    handoffs.length > 0 &&
    stepCount > 0 &&
    processNodes.every(
      (n) => n.kind === "tool_group" && n.steps.every((s) => s.icon === "agent"),
    );

  const segment: AgentSegment = {
    key: `t${turn}-s${index}-${bucket.agent}`,
    agent: bucket.agent,
    startedTime: formatShortTime(bucket.startedEpoch),
    processNodes,
    stepCount,
    messages,
    handoffs,
    handoffOnlySteps,
    active: false,
    waitingHint: null,
  };
  segment.active = isSegmentIntrinsicallyActive(segment, isTurnActive);
  return segment;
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
  activeTurn?: number;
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
    activeTurn,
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
  const targetActiveTurn = activeTurn && activeTurn > 0 ? activeTurn : maxTurn;

  const turns: TurnTimeline[] = [];

  for (let turn = 1; turn <= maxTurn; turn++) {
    const isTurnActive = runActive && turn === targetActiveTurn;
    const user = userEntries.find((e, i) => (e.turn ?? i + 1) === turn);
    const turnActivity = activity.filter((a) => a.turn === turn);
    const turnMode = turnModes?.[turn];
    const escalation = turnEscalations?.[turn];
    const leadAgent = (
      turnMode === "team" ? "mike" : turnMode === "engineer" || turnMode === "slides" ? "alex" : defaultAgent
    ).toLowerCase();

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

    const segments = buckets.map((bucket, idx) => finalizeSegment(bucket, turn, idx, isTurnActive));

    // 后处理 1：任务指派一旦被目标成员接手（后续已出现该成员的发言/操作段），
    // 指派徽章立即由“指派中”转圈收束为“OK”，不再让委派发起段一直转圈。
    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i];
      if (seg.handoffs.length === 0) continue;
      let changed = false;
      for (const h of seg.handoffs) {
        if (h.status !== "running") continue;
        const acceptedByLaterSegment = segments
          .slice(i + 1)
          .some((later) => later.agent === h.toAgent);
        if (acceptedByLaterSegment || !isTurnActive) {
          h.status = "done";
          changed = true;
        }
      }
      if (changed) {
        for (const node of seg.processNodes) {
          if (node.kind !== "tool_group") continue;
          for (const step of node.steps) {
            if (step.icon === "agent" && step.status === "running") {
              const matched = seg.handoffs.find(
                (h) =>
                  h.status === "done" &&
                  (getAgentDisplayName(h.toAgent) === step.target ||
                    h.toAgent === step.target.toLowerCase()),
              );
              if (matched) {
                step.status = "ok";
              }
            }
          }
        }
        seg.active = isSegmentIntrinsicallyActive(seg, isTurnActive);
      }
    }

    // 后处理 2：在活跃轮次的步骤间空档（例如子代理刚读完文件，正在思考或准备下一次大文件写入），
    // 保持真正执行中的成员段为 active，并附上步骤间动态提示，避免界面像“卡死”一样毫无反馈。
    if (isTurnActive && segments.length > 0) {
      const anyActive = segments.some((s) => s.active);
      if (!anyActive) {
        const turnHandoffs = terminalEvents.filter((e) => e.turn === turn && isHandoffEvent(e));
        const runningSubagentEv = [...turnHandoffs].reverse().find((e) => e.status === "running");
        const runningSubagent = runningSubagentEv ? extractHandoffTarget(runningSubagentEv) : null;

        let activeCandidate: AgentSegment | undefined;
        if (runningSubagent) {
          activeCandidate = [...segments].reverse().find((s) => s.agent === runningSubagent);
        }
        if (!activeCandidate) {
          const lastSeg = segments[segments.length - 1];
          // 若末段是子代理且该子代理的所有委派均已收束，说明子代理已交回给主控（Mike 即将发言），不再让子代理继续转圈
          const lastIsFinishedSubagent =
            lastSeg.agent !== leadAgent &&
            turnHandoffs.some((e) => extractHandoffTarget(e) === lastSeg.agent) &&
            !turnHandoffs.some(
              (e) => extractHandoffTarget(e) === lastSeg.agent && e.status === "running",
            );
          if (!lastIsFinishedSubagent) {
            activeCandidate = lastSeg;
          }
        }
        if (activeCandidate) {
          activeCandidate.active = true;
        }
      }

      for (const seg of segments) {
        if (
          seg.active &&
          !hasRunningNonHandoffStep(seg) &&
          !hasActiveReasoningNode(seg, isTurnActive) &&
          !hasStreamingSegmentText(seg, isTurnActive) &&
          !seg.handoffs.some((h) => h.status === "running")
        ) {
          seg.waitingHint = inferInterStepHint(seg);
        } else {
          seg.waitingHint = null;
        }
      }
    }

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

/**
 * 首屏渲染的轮次窗口：从最新一轮向前取，至少带上最近 minTurns 轮，
 * 并且整个窗口的步骤数不超过 maxSteps；更早的轮次在用户往上滑时自动补上。
 *
 * 历史越长，一次性渲染出的列表越高：首屏要等整段历史排完版，对话多了会变慢。
 * 把窗口按步骤数封顶，首屏的 DOM 规模就不随历史增长。
 */
export function pickInitialTurnCount(
  turns: readonly Pick<TurnTimeline, "stepCount">[],
  { minTurns = 2, maxSteps = 60 }: { minTurns?: number; maxSteps?: number } = {},
): number {
  let count = 0;
  let steps = 0;
  for (let i = turns.length - 1; i >= 0; i--) {
    const next = turns[i].stepCount;
    if (count >= minTurns && steps + next > maxSteps) break;
    steps += next;
    count += 1;
  }
  return count;
}

/** 根据当前实时状态生成精确的顶部/底部动态提示（团队协作时准确展示当前正在工作的成员，杜绝“Alex 正在指派 Alex”） */
export function describeLiveStatus(input: {
  agentLabel: string;
  leadAgent?: string;
  turnCount: number;
  terminalEvents: TerminalEvent[];
  messages: ChatMessage[];
  reasoningActive: boolean;
  segments?: AgentSegment[];
}): string {
  const { agentLabel, leadAgent, turnCount, terminalEvents, messages, reasoningActive, segments } = input;
  const turnEvents = terminalEvents.filter((e) => e.turn === turnCount);

  // 1. 优先展示正在执行的具体工具（排除 Agent/Task 委派外层工具，避免覆盖子成员真实动作）
  const runningTool = [...turnEvents]
    .reverse()
    .find(
      (e) =>
        e.kind === "tool" &&
        e.status === "running" &&
        e.toolName !== "Agent" &&
        e.toolName !== "Task",
    );

  if (runningTool) {
    const actor =
      runningTool.agent && getAgentDisplayName(runningTool.agent)
        ? getAgentDisplayName(runningTool.agent)!
        : agentLabel;
    const meta = runningTool.toolName ? TOOL_LABELS[runningTool.toolName] : undefined;
    const verb = meta?.activeVerb || "正在执行";
    const target = cleanTargetPath(runningTool.detail);
    return target ? `${actor} ${verb} ${target}` : `${actor} ${verb}…`;
  }

  // 2. 流式思考中
  if (reasoningActive) {
    return `${agentLabel} 正在思考`;
  }

  // 3. 流式文本输出中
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

  // 4. 活跃段处于步骤间思考/等待空档（例如刚读完文件，准备写下一个文件）
  if (segments && segments.length > 0) {
    const activeSeg = [...segments].reverse().find((s) => s.active);
    if (activeSeg?.waitingHint) {
      const actor = getAgentDisplayName(activeSeg.agent) || agentLabel;
      return `${actor} ${activeSeg.waitingHint}`;
    }
  }

  // 5. 委派工具 / 子代理阶段进行中：
  //    - 若目标子成员已经产生实际动作/发言，说明已接手执行，展示该子成员的上下文状态（绝不展示“X 正在指派 X”）
  //    - 若目标子成员尚未开始，由发起方（Mike）展示“Mike 正在指派 Alex”
  const runningHandoff = [...turnEvents]
    .reverse()
    .find((e) => isHandoffEvent(e) && e.status === "running");

  if (runningHandoff) {
    const targetId = extractHandoffTarget(runningHandoff);
    const targetName = targetId
      ? getAgentDisplayName(targetId) || targetId
      : cleanTargetPath(runningHandoff.detail);

    const targetHasStarted = Boolean(
      targetId &&
        (segments?.some((s) => s.agent === targetId) ||
          turnEvents.some((e) => !isHandoffEvent(e) && e.agent?.toLowerCase() === targetId) ||
          messages.some(
            (m) => m.turn === turnCount && m.agent.toLowerCase() === targetId && m.text.trim().length > 0,
          )),
    );

    if (targetHasStarted && targetId) {
      const lastTargetTool = [...turnEvents]
        .reverse()
        .find((e) => e.kind === "tool" && !isHandoffEvent(e) && e.agent?.toLowerCase() === targetId);
      const hint = lastTargetTool ? hintFromCompletedTool(lastTargetTool.toolName) : "正在执行任务…";
      return `${targetName} ${hint}`;
    }

    if (runningHandoff.kind === "stage" && targetName) {
      return `${targetName} 正在执行任务…`;
    }

    const fromCandidates = [runningHandoff.handoffFrom, runningHandoff.agent, leadAgent];
    const fromId = fromCandidates.find(
      (id): id is string => Boolean(id && id.trim() && id.toLowerCase() !== targetId),
    );
    const fromName = fromId ? getAgentDisplayName(fromId) || fromId : null;

    if (fromName && targetName && fromName !== targetName) {
      return `${fromName} 正在指派 ${targetName}`;
    }
    if (targetName) {
      return `${targetName} 正在执行任务…`;
    }
  }

  return `${agentLabel} 正在处理`;
}
