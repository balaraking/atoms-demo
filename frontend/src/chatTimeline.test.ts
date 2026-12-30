import { describe, expect, it } from "vitest";

import {
  buildTurnTimelines,
  describeLiveStatus,
  formatToolStep,
  pickInitialTurnCount,
  summarizeReasoningLine,
} from "./chatTimeline";
import type { ActivityItem, ChatMessage, ReasoningBlock, TerminalEvent } from "./stores/agui";

const T0 = 1760000000000;

function ev(partial: Partial<TerminalEvent> & { key: number; kind: TerminalEvent["kind"]; label: string }): TerminalEvent {
  return {
    inTimeline: true,
    turn: 1,
    time: "22:11:05",
    epochMs: T0,
    ...partial,
  };
}

describe("formatToolStep", () => {
  it("本地化常见工具名称并去掉 ./ 前缀", () => {
    expect(
      formatToolStep(
        ev({ key: 1, kind: "tool", label: "⚙ Write", toolName: "Write", detail: "./index.html", status: "ok" }),
      ),
    ).toMatchObject({ action: "写入文件", target: "index.html", icon: "write", status: "ok", isError: false });

    expect(
      formatToolStep(
        ev({ key: 2, kind: "tool", label: "⚙ Read", toolName: "Read", detail: "./src/search.js", status: "ok" }),
      ),
    ).toMatchObject({ action: "读取文件", target: "src/search.js", icon: "read" });

    expect(
      formatToolStep(
        ev({ key: 3, kind: "tool", label: "⚙ Glob", toolName: "Glob", detail: ".", status: "ok" }),
      ),
    ).toMatchObject({ action: "查找文件", target: ".", icon: "search" });

    expect(
      formatToolStep(
        ev({ key: 4, kind: "tool", label: "⚙ Agent", toolName: "Agent", detail: "iris", status: "ok" }),
      ),
    ).toMatchObject({ action: "委派成员", target: "Iris", icon: "agent" });

    expect(
      formatToolStep(
        ev({ key: 5, kind: "tool", label: "⚙ Agent", toolName: "Agent", detail: "sarah", status: "ok" }),
      ),
    ).toMatchObject({ action: "委派成员", target: "Sarah", icon: "agent" });
  });

  it("失败工具调用标记为 error 并保留报错原因", () => {
    const step = formatToolStep(
      ev({
        key: 4,
        kind: "tool",
        label: "⚙ Write",
        toolName: "Write",
        detail: "",
        status: "error",
        tone: "error",
        error: "Input truncated",
      }),
    );
    expect(step.isError).toBe(true);
    expect(step.status).toBe("error");
    expect(step.error).toBe("Input truncated");
  });
});

describe("buildTurnTimelines", () => {
  it("按发生顺序交错思考、步骤说明与工具卡片，并把最终总结分离到时间线下方", () => {
    const reasonings: ReasoningBlock[] = [
      { id: "r1", turn: 1, text: "先确定结构", done: true, startedMs: T0, endedMs: T0 + 1500 },
    ];
    const messages: ChatMessage[] = [
      { id: "m1", agent: "alex", text: "先创建入口 `index.html`：", done: true, turn: 1 },
      { id: "m_empty", agent: "alex", text: "   ", done: true, turn: 1 },
      { id: "m2", agent: "alex", text: "接下来写样式和脚本：", done: true, turn: 1 },
      { id: "m_final", agent: "alex", text: "项目已完成。\n\n## 项目结构", done: true, turn: 1 },
    ];
    const terminalEvents: TerminalEvent[] = [
      ev({ key: 10, kind: "tool", label: "⚙ Write", toolName: "Write", detail: "./index.html", status: "ok" }),
      ev({ key: 11, kind: "tool", label: "📝 文件更新", detail: "./index.html", inTimeline: false }),
      ev({ key: 12, kind: "tool", label: "⚙ Write", toolName: "Write", detail: "./styles/main.css", status: "ok" }),
      ev({ key: 13, kind: "tool", label: "⚙ Write", toolName: "Write", detail: "./src/app.js", status: "ok" }),
    ];
    const activity: ActivityItem[] = [
      { key: 1, turn: 1, kind: "reasoning", reasoningId: "r1", epochMs: T0 },
      { key: 2, turn: 1, kind: "text", messageId: "m1", epochMs: T0 + 1600 },
      { key: 3, turn: 1, kind: "steps", eventKeys: [10], epochMs: T0 + 1700 },
      { key: 4, turn: 1, kind: "text", messageId: "m_empty", epochMs: T0 + 1800 },
      { key: 5, turn: 1, kind: "text", messageId: "m2", epochMs: T0 + 1900 },
      { key: 6, turn: 1, kind: "steps", eventKeys: [12, 13], epochMs: T0 + 2000 },
      { key: 7, turn: 1, kind: "text", messageId: "m_final", epochMs: T0 + 3000 },
    ];

    const turns = buildTurnTimelines({
      userEntries: [{ key: 1, text: "写一个百度搜索页面", turn: 1 }],
      messages,
      terminalEvents,
      activity,
      reasonings,
      runActive: false,
      defaultAgent: "alex",
    });

    expect(turns).toHaveLength(1);
    const t = turns[0];
    expect(t.stepCount).toBe(3);
    // 空文本 m_empty 已被过滤；m_final 被分离为最终答复
    expect(t.processNodes.map((n) => n.kind)).toEqual([
      "reasoning",
      "narration",
      "tool_group",
      "narration",
      "tool_group",
    ]);
    expect(t.finalMessages.map((m) => m.id)).toEqual(["m_final"]);
    const group2 = t.processNodes[4];
    expect(group2.kind).toBe("tool_group");
    if (group2.kind === "tool_group") {
      expect(group2.steps.map((s) => `${s.action}:${s.target}`)).toEqual([
        "写入文件:styles/main.css",
        "写入文件:src/app.js",
      ]);
    }
  });

  it("流式期间未收到任何文字的空消息不会渲染空气泡", () => {
    const turns = buildTurnTimelines({
      userEntries: [{ key: 1, text: "hello", turn: 1 }],
      messages: [{ id: "m1", agent: "alex", text: "", done: false, turn: 1 }],
      terminalEvents: [],
      activity: [{ key: 1, turn: 1, kind: "text", messageId: "m1", epochMs: T0 }],
      reasonings: [],
      runActive: true,
      defaultAgent: "alex",
    });
    expect(turns[0].processNodes).toEqual([]);
    expect(turns[0].finalMessages).toEqual([]);
    expect(turns[0].hasAssistantContent).toBe(false);
  });

  it("多轮对话严格按轮次隔离，互不串轮", () => {
    const turns = buildTurnTimelines({
      userEntries: [
        { key: 1, text: "第一轮", turn: 1 },
        { key: 2, text: "第二轮", turn: 2 },
      ],
      messages: [
        { id: "m1", agent: "alex", text: "第一轮完成", done: true, turn: 1 },
        { id: "m2", agent: "alex", text: "第二轮完成", done: true, turn: 2 },
      ],
      terminalEvents: [
        ev({ key: 10, kind: "tool", label: "⚙ Write", toolName: "Write", detail: "a.html", turn: 1, status: "ok" }),
      ],
      activity: [
        { key: 1, turn: 1, kind: "steps", eventKeys: [10], epochMs: T0 },
        { key: 2, turn: 1, kind: "text", messageId: "m1", epochMs: T0 + 10 },
        { key: 3, turn: 2, kind: "text", messageId: "m2", epochMs: T0 + 20 },
      ],
      reasonings: [],
      runActive: false,
      defaultAgent: "alex",
    });
    expect(turns).toHaveLength(2);
    expect(turns[0].stepCount).toBe(1);
    expect(turns[0].finalMessages.map((m) => m.id)).toEqual(["m1"]);
    expect(turns[1].stepCount).toBe(0);
    expect(turns[1].finalMessages.map((m) => m.id)).toEqual(["m2"]);
  });
});

describe("describeLiveStatus", () => {
  it("正在执行工具时显示具体动作和目标文件，而不是写死正在思考", () => {
    expect(
      describeLiveStatus({
        agentLabel: "Alex",
        turnCount: 1,
        terminalEvents: [
          ev({ key: 1, kind: "tool", label: "⚙ Write", toolName: "Write", detail: "./index.html", status: "running" }),
        ],
        messages: [],
        reasoningActive: false,
      }),
    ).toBe("Alex 正在写入 index.html");
  });

  it("思考中显示正在思考，输出中显示正在输出", () => {
    expect(
      describeLiveStatus({
        agentLabel: "Alex",
        turnCount: 1,
        terminalEvents: [],
        messages: [],
        reasoningActive: true,
      }),
    ).toBe("Alex 正在思考");

    expect(
      describeLiveStatus({
        agentLabel: "Alex",
        turnCount: 1,
        terminalEvents: [],
        messages: [{ id: "m1", agent: "alex", text: "已完成", done: false, turn: 1 }],
        reasoningActive: false,
      }),
    ).toBe("Alex 正在输出");
  });
});

describe("summarizeReasoningLine", () => {
  it("提取最新有效行并去除 Markdown 列表前缀与尾随空行", () => {
    expect(summarizeReasoningLine("")).toBe("");
    expect(summarizeReasoningLine("   \n\n  ")).toBe("");
    expect(summarizeReasoningLine("先看结构\n\n1. 封面 — 冬季阿勒泰 7 天深度游\n   ")).toBe(
      "封面 — 冬季阿勒泰 7 天深度游",
    );
    expect(summarizeReasoningLine("Line 1\n- 规划排版与配色\n")).toBe("规划排版与配色");
  });

  it("纯思考阶段（stepCount === 0）依然保留完整 reasoning 节点和耗时信息", () => {
    const turns = buildTurnTimelines({
      userEntries: [{ key: 1, text: "制作一份 9 页幻灯片", turn: 1 }],
      messages: [],
      terminalEvents: [],
      activity: [{ key: 1, turn: 1, kind: "reasoning", reasoningId: "r1", epochMs: T0 }],
      reasonings: [
        {
          id: "r1",
          turn: 1,
          text: "先确定每页主题与节奏\n2. 路线总览",
          done: true,
          startedMs: T0,
          endedMs: T0 + 2400,
        },
      ],
      runActive: false,
      defaultAgent: "alex",
    });

    expect(turns).toHaveLength(1);
    expect(turns[0].stepCount).toBe(0);
    expect(turns[0].hasAssistantContent).toBe(true);
    expect(turns[0].processNodes).toHaveLength(1);
    const node = turns[0].processNodes[0];
    expect(node.kind).toBe("reasoning");
    if (node.kind === "reasoning") {
      expect(node.durationSec).toBe("2.4s");
    }
  });
});

describe("multi-agent team dialogue segments & handoffs", () => {
  it("将同一轮内的 Mike → Emma → Mike → Alex → Mike 协作拆分为独立发言段并生成去重 OK 交接徽章", () => {
    const messages: ChatMessage[] = [
      { id: "m1", agent: "", text: "请先整理首版 PRD 与核心功能范围。 @Emma", done: true, turn: 1 },
      { id: "m2", agent: "emma", text: "收到，我已梳理 P0/P1 清单，请 @Mike 确认后交由 @Alex 开发。", done: true, turn: 1 },
      { id: "m3", agent: "", text: "好的，按 Emma 的 PRD 开始搭建前端页面。 @Alex", done: true, turn: 1 },
      { id: "m4", agent: "alex", text: "收到，已完成页面编写并通过自检，请 @Mike 复核。", done: true, turn: 1 },
      { id: "m5", agent: "", text: "整体已验收通过，右侧可直接预览体验。", done: true, turn: 1 },
    ];
    const terminalEvents: TerminalEvent[] = [
      ev({
        key: 10,
        kind: "tool",
        label: "⚙ Agent",
        toolName: "Agent",
        toolCallId: "tu-emma",
        detail: "emma",
        handoffTo: "emma",
        handoffTask: "梳理首版 PRD",
        status: "ok",
        epochMs: T0 + 1000,
      }),
      ev({
        key: 11,
        kind: "stage",
        agent: "emma",
        label: "▶ emma 开始",
        toolCallId: "tu-emma",
        handoffTo: "emma",
        handoffFrom: "mike",
        handoffTask: "梳理首版 PRD",
        status: "ok",
        epochMs: T0 + 1050,
      }),
      ev({
        key: 20,
        kind: "tool",
        label: "⚙ Agent",
        toolName: "Agent",
        toolCallId: "tu-alex",
        detail: "alex",
        handoffTo: "alex",
        handoffTask: "搭建前端页面",
        status: "ok",
        epochMs: T0 + 3000,
      }),
      ev({
        key: 21,
        kind: "stage",
        agent: "alex",
        label: "▶ alex 开始",
        toolCallId: "tu-alex",
        handoffTo: "alex",
        handoffFrom: "mike",
        handoffTask: "搭建前端页面",
        status: "ok",
        epochMs: T0 + 3050,
      }),
      ev({
        key: 22,
        kind: "tool",
        agent: "alex",
        label: "⚙ Write",
        toolName: "Write",
        detail: "./index.html",
        status: "ok",
        epochMs: T0 + 3500,
      }),
      ev({
        key: 23,
        kind: "tool",
        agent: "alex",
        label: "⚙ Write",
        toolName: "Write",
        detail: "./src/app.js",
        status: "ok",
        epochMs: T0 + 3800,
      }),
      ev({
        key: 30,
        kind: "tool",
        label: "⚙ Read",
        toolName: "Read",
        detail: "./index.html",
        status: "ok",
        epochMs: T0 + 5000,
      }),
    ];
    const activity: ActivityItem[] = [
      { key: 1, turn: 1, kind: "text", messageId: "m1", epochMs: T0 + 500 },
      { key: 2, turn: 1, kind: "steps", eventKeys: [10, 11], epochMs: T0 + 1000 },
      { key: 3, turn: 1, kind: "text", messageId: "m2", epochMs: T0 + 2000 },
      { key: 4, turn: 1, kind: "text", messageId: "m3", epochMs: T0 + 2500 },
      { key: 5, turn: 1, kind: "steps", eventKeys: [20, 21, 22, 23], epochMs: T0 + 3000 },
      { key: 6, turn: 1, kind: "text", messageId: "m4", epochMs: T0 + 4500 },
      { key: 7, turn: 1, kind: "steps", eventKeys: [30], epochMs: T0 + 5000 },
      { key: 8, turn: 1, kind: "text", messageId: "m5", epochMs: T0 + 5500 },
    ];

    const turns = buildTurnTimelines({
      userEntries: [{ key: 1, text: "我要实现一个 atoms 网站，请规划架构并落地", turn: 1 }],
      messages,
      terminalEvents,
      activity,
      reasonings: [],
      runActive: false,
      defaultAgent: "alex",
      turnModes: { 1: "team" },
      turnEscalations: {
        1: { from: "engineer", to: "team", reason: "检测到架构设计需求，已自动切换为团队模式" },
      },
    });

    expect(turns).toHaveLength(1);
    const t = turns[0];
    expect(t.escalation?.to).toBe("team");
    expect(t.segments.map((s) => s.agent)).toEqual(["mike", "emma", "mike", "alex", "mike"]);

    // Segment 0 (Mike -> Emma): delegation message promoted to visible body + 1 deduplicated OK handoff
    expect(t.segments[0].messages.map((m) => m.id)).toEqual(["m1"]);
    expect(t.segments[0].stepCount).toBe(1);
    expect(t.segments[0].handoffOnlySteps).toBe(true);
    expect(t.segments[0].handoffs).toEqual([
      expect.objectContaining({ toAgent: "emma", status: "done", toolCallId: "tu-emma" }),
    ]);

    // Segment 1 (Emma): own reply, no handoffs
    expect(t.segments[1].messages.map((m) => m.id)).toEqual(["m2"]);
    expect(t.segments[1].handoffs).toEqual([]);

    // Segment 2 (Mike -> Alex): delegation message + 1 deduplicated OK handoff
    expect(t.segments[2].messages.map((m) => m.id)).toEqual(["m3"]);
    expect(t.segments[2].stepCount).toBe(1);
    expect(t.segments[2].handoffs).toEqual([
      expect.objectContaining({ toAgent: "alex", status: "done", toolCallId: "tu-alex" }),
    ]);

    // Segment 3 (Alex): 2 file write steps + Alex's own reply
    expect(t.segments[3].stepCount).toBe(2);
    expect(t.segments[3].messages.map((m) => m.id)).toEqual(["m4"]);

    // Segment 4 (Mike): 1 Read review step + final summary
    expect(t.segments[4].stepCount).toBe(1);
    expect(t.segments[4].messages.map((m) => m.id)).toEqual(["m5"]);
  });

  it("团队协作进行中时，底部状态栏精准展示当前工作的子成员名称", () => {
    expect(
      describeLiveStatus({
        agentLabel: "Mike",
        turnCount: 1,
        terminalEvents: [
          ev({
            key: 1,
            kind: "tool",
            agent: "alex",
            label: "⚙ Write",
            toolName: "Write",
            detail: "./src/app.js",
            status: "running",
          }),
        ],
        messages: [],
        reasoningActive: false,
      }),
    ).toBe("Alex 正在写入 src/app.js");

    expect(
      describeLiveStatus({
        agentLabel: "Mike",
        turnCount: 1,
        terminalEvents: [
          ev({
            key: 2,
            kind: "stage",
            agent: "emma",
            label: "▶ emma 开始",
            handoffTo: "emma",
            status: "running",
          }),
        ],
        messages: [],
        reasoningActive: false,
      }),
    ).toBe("Emma 正在执行任务…");
  });

  it("Mike 指派 Alex：在 Alex 尚未接手前显示“指派中”，Alex 开始执行后指派徽章立即收束为 OK 且 Alex 保持活跃转圈", () => {
    const baseUser = [{ key: 1, text: "重做游戏精灵图集", turn: 1 }];
    const handoffEvents: TerminalEvent[] = [
      ev({
        key: 10,
        kind: "tool",
        label: "⚙ Agent",
        toolName: "Agent",
        toolCallId: "tu-alex",
        detail: "alex",
        handoffTo: "alex",
        handoffTask: "重做精灵图集与场景表现",
        status: "running",
        epochMs: T0 + 500,
      }),
      ev({
        key: 11,
        kind: "stage",
        agent: "alex",
        label: "▶ alex 开始",
        toolCallId: "tu-alex",
        handoffTo: "alex",
        handoffFrom: "mike",
        handoffTask: "重做精灵图集与场景表现",
        status: "running",
        epochMs: T0 + 600,
      }),
    ];

    // 阶段 1：Alex 尚未产出任何内容，Mike 委派徽章保持 running，状态提示“Mike 正在指派 Alex”
    const beforeAlexTurns = buildTurnTimelines({
      userEntries: baseUser,
      messages: [{ id: "m1", agent: "", text: "交给你来重做精灵图集 @Alex", done: true, turn: 1 }],
      terminalEvents: handoffEvents,
      activity: [
        { key: 1, turn: 1, kind: "text", messageId: "m1", epochMs: T0 + 200 },
        { key: 2, turn: 1, kind: "steps", eventKeys: [10, 11], epochMs: T0 + 500 },
      ],
      reasonings: [],
      runActive: true,
      defaultAgent: "mike",
      activeTurn: 1,
      turnModes: { 1: "team" },
    });

    expect(beforeAlexTurns[0].segments).toHaveLength(1);
    expect(beforeAlexTurns[0].segments[0].agent).toBe("mike");
    expect(beforeAlexTurns[0].segments[0].handoffs[0].status).toBe("running");
    expect(beforeAlexTurns[0].segments[0].active).toBe(true);
    expect(
      describeLiveStatus({
        agentLabel: "Mike",
        leadAgent: "mike",
        turnCount: 1,
        terminalEvents: [handoffEvents[0]],
        messages: [{ id: "m1", agent: "", text: "交给你 @Alex", done: true, turn: 1 }],
        reasoningActive: false,
        segments: beforeAlexTurns[0].segments,
      }),
    ).toBe("Mike 正在指派 Alex");

    // 阶段 2：Alex 已开始发言并读完 src/main.js，此时 Agent 外层工具依然 running，
    // 但 Alex 已处于读完文件后的思考空档（复现截图 1 场景）
    const alexReadEv = ev({
      key: 20,
      kind: "tool",
      agent: "alex",
      label: "⚙ Read",
      toolName: "Read",
      detail: "./src/main.js",
      status: "ok",
      epochMs: T0 + 2000,
    });
    const afterReadEvents = [...handoffEvents, alexReadEv];
    const afterReadMessages: ChatMessage[] = [
      { id: "m1", agent: "", text: "交给你来重做精灵图集 @Alex", done: true, turn: 1 },
      { id: "m2", agent: "alex", text: "收到，先读取现有代码确认结构。", done: true, turn: 1 },
    ];
    const afterReadTurns = buildTurnTimelines({
      userEntries: baseUser,
      messages: afterReadMessages,
      terminalEvents: afterReadEvents,
      activity: [
        { key: 1, turn: 1, kind: "text", messageId: "m1", epochMs: T0 + 200 },
        { key: 2, turn: 1, kind: "steps", eventKeys: [10, 11], epochMs: T0 + 500 },
        { key: 3, turn: 1, kind: "text", messageId: "m2", epochMs: T0 + 1500 },
        { key: 4, turn: 1, kind: "steps", eventKeys: [20], epochMs: T0 + 2000 },
      ],
      reasonings: [],
      runActive: true,
      defaultAgent: "mike",
      activeTurn: 1,
      turnModes: { 1: "team" },
    });

    expect(afterReadTurns[0].segments).toHaveLength(2);
    const [mikeSeg, alexSeg] = afterReadTurns[0].segments;
    // Mike 的指派徽章必须已变为 done（OK | Alex），且 Mike 段不再 active
    expect(mikeSeg.handoffs[0].status).toBe("done");
    expect(mikeSeg.active).toBe(false);
    // Alex 段必须保持 active，并给出读完文件后的动态等待提示
    expect(alexSeg.agent).toBe("alex");
    expect(alexSeg.active).toBe(true);
    expect(alexSeg.waitingHint).toBe("已读取文件，正在分析并准备下一步");

    // 底部与顶部状态提示绝不能出现“Alex 正在指派 Alex”
    const liveStatus = describeLiveStatus({
      agentLabel: "Alex",
      leadAgent: "mike",
      turnCount: 1,
      terminalEvents: afterReadEvents,
      messages: afterReadMessages,
      reasoningActive: false,
      segments: afterReadTurns[0].segments,
    });
    expect(liveStatus).not.toContain("指派");
    expect(liveStatus).toBe("Alex 已读取文件，正在分析并准备下一步");

    // 阶段 3：Alex 正在执行耗时写入（Write running）——卡片使用进行态动词“正在写入”，不再重复显示 waitingHint
    const alexWriteRunning = ev({
      key: 21,
      kind: "tool",
      agent: "alex",
      label: "⚙ Write",
      toolName: "Write",
      detail: "./src/game/sprites_enemies.js",
      status: "running",
      epochMs: T0 + 3000,
    });
    expect(formatToolStep(alexWriteRunning)).toMatchObject({
      action: "写入文件",
      activeAction: "正在写入",
      status: "running",
    });
    const writingTurns = buildTurnTimelines({
      userEntries: baseUser,
      messages: afterReadMessages,
      terminalEvents: [...afterReadEvents, alexWriteRunning],
      activity: [
        { key: 1, turn: 1, kind: "text", messageId: "m1", epochMs: T0 + 200 },
        { key: 2, turn: 1, kind: "steps", eventKeys: [10, 11], epochMs: T0 + 500 },
        { key: 3, turn: 1, kind: "text", messageId: "m2", epochMs: T0 + 1500 },
        { key: 4, turn: 1, kind: "steps", eventKeys: [20, 21], epochMs: T0 + 2000 },
      ],
      reasonings: [],
      runActive: true,
      defaultAgent: "mike",
      activeTurn: 1,
      turnModes: { 1: "team" },
    });
    expect(writingTurns[0].segments[1].active).toBe(true);
    expect(writingTurns[0].segments[1].waitingHint).toBeNull();
    expect(
      describeLiveStatus({
        agentLabel: "Alex",
        leadAgent: "mike",
        turnCount: 1,
        terminalEvents: [...afterReadEvents, alexWriteRunning],
        messages: afterReadMessages,
        reasoningActive: false,
        segments: writingTurns[0].segments,
      }),
    ).toBe("Alex 正在写入 src/game/sprites_enemies.js");

    // 阶段 4：RUN_FINISHED 后所有段均收束为非活跃，无残留 waitingHint
    const finishedTurns = buildTurnTimelines({
      userEntries: baseUser,
      messages: afterReadMessages,
      terminalEvents: afterReadEvents.map((e) => ({ ...e, status: "ok" as const })),
      activity: [
        { key: 1, turn: 1, kind: "text", messageId: "m1", epochMs: T0 + 200 },
        { key: 2, turn: 1, kind: "steps", eventKeys: [10, 11], epochMs: T0 + 500 },
        { key: 3, turn: 1, kind: "text", messageId: "m2", epochMs: T0 + 1500 },
        { key: 4, turn: 1, kind: "steps", eventKeys: [20], epochMs: T0 + 2000 },
      ],
      reasonings: [],
      runActive: false,
      defaultAgent: "mike",
      activeTurn: 1,
      turnModes: { 1: "team" },
    });
    expect(finishedTurns[0].segments.every((s) => !s.active && s.waitingHint === null)).toBe(true);
  });
});

describe("pickInitialTurnCount", () => {
  const turns = (steps: number[]) => steps.map((stepCount, i) => ({ stepCount, turn: i + 1 }));

  it("轻量对话：步骤总数在预算内时全部轮次都进首屏", () => {
    expect(pickInitialTurnCount(turns([0, 4, 6, 8, 10, 12]))).toBe(6);
  });

  it("至少带最近两轮，哪怕它们步骤很多", () => {
    expect(pickInitialTurnCount(turns([130, 50, 20, 0]))).toBe(2);
  });

  it("按步骤预算从最新一轮向前取，超出的更早轮次留给按需加载", () => {
    // 最新两轮共 30 步；再加第三轮（25 步）仍在预算内，第四轮（40 步）会超出
    expect(pickInitialTurnCount(turns([40, 25, 10, 20]))).toBe(3);
  });

  it("没有历史时为 0", () => {
    expect(pickInitialTurnCount([])).toBe(0);
  });
});
