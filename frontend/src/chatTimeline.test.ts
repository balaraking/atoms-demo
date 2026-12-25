import { describe, expect, it } from "vitest";

import {
  buildTurnTimelines,
  describeLiveStatus,
  formatToolStep,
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
