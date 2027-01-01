import { beforeEach, describe, expect, it } from "vitest";
import { createPinia, setActivePinia } from "pinia";

import { mergeWorkspaceFiles, normalizeWorkspacePath, useAguiStore } from "./agui";

const T0 = 1760000000000;

function frame(type: string, rest: Record<string, any> = {}): Record<string, any> {
  return { type, ...rest };
}

beforeEach(() => {
  setActivePinia(createPinia());
});

describe("useAguiStore.dispatch", () => {
  it("流式文本按 messageId 拼接，并保留 agent 归因", () => {
    const s = useAguiStore();
    s.dispatch(frame("TEXT_MESSAGE_START", { messageId: "m1", agent: "alex", timestamp: T0 }));
    s.dispatch(frame("TEXT_MESSAGE_CONTENT", { messageId: "m1", delta: "写好", timestamp: T0 + 1 }));
    s.dispatch(frame("TEXT_MESSAGE_CONTENT", { messageId: "m1", delta: "了", timestamp: T0 + 2 }));
    s.dispatch(frame("TEXT_MESSAGE_END", { messageId: "m1", timestamp: T0 + 3 }));
    s.dispatch(frame("TEXT_MESSAGE_START", { messageId: "m2", timestamp: T0 + 4 }));
    s.dispatch(frame("TEXT_MESSAGE_CONTENT", { messageId: "m2", delta: "主会话", timestamp: T0 + 5 }));
    expect(s.messages.map((m) => [m.id, m.agent, m.text, m.done])).toEqual([
      ["m1", "alex", "写好了", true],
      ["m2", "", "主会话", false],
    ]);
  });

  it("乱序 delta（未 START 的 messageId）不丢字", () => {
    const s = useAguiStore();
    s.dispatch(frame("TEXT_MESSAGE_CONTENT", { messageId: "mx", delta: "孤立增量" }));
    // 服务端会合成 START；这里只断言内容不会静默丢失
    expect(JSON.stringify(s.messages.map((m) => m.text))).toContain("孤立增量");
  });

  it("RUN_STARTED 进入运行态并静音错误收集；RUN_FINISHED 后开启（Review Focus #5）", () => {
    const s = useAguiStore();
    s.dispatch(frame("RUN_STARTED"));
    expect(s.runActive).toBe(true);
    // 生成中途 index.html 已写、src/app.js 未写：模块 404 是常态，不得弹横幅
    s.reportPreviewError({ message: "Failed to fetch dynamically imported module", file: "", line: 0 });
    expect(s.errors).toEqual([]);

    s.dispatch(
      frame("RUN_FINISHED", {
        result: {
          version_seq: 1,
          duration_ms: 745441,
          usage: { input_tokens: 116601, cache_read_input_tokens: 3712576, output_tokens: 132774 },
          cost_usd: 5.7586,
        },
      }),
    );
    expect(s.runActive).toBe(false);
    expect(s.turnStats).toEqual({
      durationMs: 745441,
      tokens: Math.round(116601 + 132774 * 5 + 3712576 * 0.1),
      costUsd: 5.7586,
      versionSeq: 1,
    });
    s.reportPreviewError({ message: "x is not defined", file: "src/app.js", line: 12 });
    s.reportPreviewError({ message: "x is not defined", file: "src/app.js", line: 12 });
    expect(s.errors).toEqual([{ message: "x is not defined", file: "src/app.js", line: 12 }]);
  });

  it("空项目静止态调用 enableErrorCollection 可收集白屏与资源 404 错误", () => {
    const s = useAguiStore();
    expect(s.collectErrors).toBe(false);
    s.enableErrorCollection();
    expect(s.collectErrors).toBe(true);
    s.reportPreviewError({
      kind: "blank-screen",
      message: "检测到预览页面白屏",
      file: "",
      line: 0,
    });
    expect(s.errors).toHaveLength(1);
    expect(s.errors[0].kind).toBe("blank-screen");
  });

  it("RUN_ERROR 退出运行态并保留错误文案", () => {
    const s = useAguiStore();
    s.dispatch(frame("RUN_STARTED"));
    s.dispatch(frame("RUN_ERROR", { message: "演示暂停：今日 token 预算已用完", code: "daily_budget" }));
    expect(s.runActive).toBe(false);
    expect(s.lastRunError).toContain("演示暂停");
  });

  it("files.changed / SUBAGENT / cage.denied 进终端事件", () => {
    const s = useAguiStore();
    s.dispatch(frame("CUSTOM", { name: "files.changed", value: { changed: ["index.html", "src/app.js"] } }));
    expect(s.filesChanged).toEqual(["index.html", "src/app.js"]);
    s.dispatch(frame("SUBAGENT_STARTED", { subagentRunId: "s1", name: "alex" }));
    s.dispatch(frame("SUBAGENT_FINISHED", { subagentRunId: "s1" }));
    s.dispatch(frame("CUSTOM", { name: "cage.denied", value: { tool: "Read", path: "/etc/passwd" } }));
    const labels = s.terminalEvents.map((e) => [e.kind, e.tone]);
    expect(labels).toEqual([
      ["tool", "muted"],
      ["stage", "muted"],
      ["stage", "muted"],
      ["cage", "error"],
    ]);
  });

  it("终端时间用帧的原始时间戳，而不是回放时刻", () => {
    const s = useAguiStore();
    s.dispatch(frame("RUN_STARTED", { timestamp: T0 }));
    s.dispatch(frame("CUSTOM", { name: "files.changed", value: { changed: ["a.js"] } }));
    expect(s.terminalEvents[0].time).not.toBe(s.terminalEvents[1].time);
    expect(s.terminalEvents[0].epochMs).toBe(T0);
    expect(s.terminalEvents[1].epochMs).toBeNull();
  });

  it("工具结果过长时截断显示", () => {
    const s = useAguiStore();
    s.dispatch(frame("TOOL_CALL_RESULT", { messageId: "x", toolCallId: "t", content: "x".repeat(1000) }));
    expect(s.terminalEvents[0].detail!.length).toBeLessThan(200);
  });

  it("replayEvents 把历史帧重放进同一状态", () => {
    const s = useAguiStore();
    const events = JSON.stringify([
      frame("RUN_STARTED"),
      frame("TEXT_MESSAGE_START", { messageId: "m1" }),
      frame("TEXT_MESSAGE_CONTENT", { messageId: "m1", delta: "历史消息" }),
      frame("TEXT_MESSAGE_END", { messageId: "m1" }),
      frame("RUN_FINISHED", { result: { version_seq: 3, duration_ms: 10, usage: { input_tokens: 4 } } }),
    ]);
    s.replayEvents(events);
    expect(s.messages[0].text).toBe("历史消息");
    expect(s.runActive).toBe(false);
    expect(s.turnStats?.versionSeq).toBe(3);
    expect(s.turnStats?.tokens).toBe(4);
  });

  it("replayEvents 容忍坏数据", () => {
    const s = useAguiStore();
    s.replayEvents(null);
    s.replayEvents("not-json");
    s.replayEvents("[1, 2]");
    expect(s.messages).toEqual([]);
  });
});

// ============ 评审修复（I3 / I4 / I8 / 时间戳）============

describe("review fixes", () => {
  it("I3: reset() 保留 lastRunError（失败发送不被 loadDetail 清掉）；RUN_STARTED 才清", () => {
    const s = useAguiStore();
    s.dispatch(frame("RUN_ERROR", { message: "演示暂停：今日 token 预算已用完", code: "daily_budget" }));
    expect(s.lastRunError).toContain("演示暂停");
    s.reset(); // loadDetail 会调它
    expect(s.lastRunError).toContain("演示暂停");
    s.dispatch(frame("RUN_STARTED"));
    expect(s.lastRunError).toBeNull();
  });

  it("I3: didTurnStart 区分'真的开跑'与预检拒绝（决定失败后是否重载回放）", async () => {
    const { didTurnStart } = await import("./agui");
    expect(didTurnStart([{ type: "RUN_ERROR", message: "x" }])).toBe(false);
    expect(didTurnStart([{ type: "RUN_STARTED" }, { type: "RUN_FINISHED" }])).toBe(true);
    expect(didTurnStart([])).toBe(false);
  });

  it("I4: 每条助手消息带 turn 编号（RUN_STARTED 自增；跨轮不串）", () => {
    const s = useAguiStore();
    s.dispatch(frame("RUN_STARTED"));
    s.dispatch(frame("TEXT_MESSAGE_START", { messageId: "m1" }));
    s.dispatch(frame("TEXT_MESSAGE_CONTENT", { messageId: "m1", delta: "a1" }));
    s.dispatch(frame("TEXT_MESSAGE_START", { messageId: "m2" }));
    s.dispatch(frame("TEXT_MESSAGE_CONTENT", { messageId: "m2", delta: "a2" }));
    s.dispatch(frame("RUN_FINISHED", { result: {} }));
    s.dispatch(frame("RUN_STARTED"));
    s.dispatch(frame("TEXT_MESSAGE_START", { messageId: "m3" }));
    expect(s.messages.map((m) => [m.id, m.turn])).toEqual([
      ["m1", 1],
      ["m2", 1],
      ["m3", 2],
    ]);
    s.reset();
    expect(s.turnCount).toBe(0);
  });

  it("I8: TOOL_CALL_ARGS 把文件路径填进终端行；SUBAGENT_FINISHED 显示角色名", () => {
    const s = useAguiStore();
    s.dispatch(frame("TOOL_CALL_START", { toolCallId: "tc1", toolCallName: "Write" }));
    s.dispatch(frame("TOOL_CALL_ARGS", { toolCallId: "tc1", delta: JSON.stringify({ file_path: "src/app.js", content: "..." }) }));
    const tool = s.terminalEvents[0];
    expect(tool.detail).toBe("src/app.js");

    s.dispatch(frame("SUBAGENT_STARTED", { subagentRunId: "sr1", name: "alex" }));
    s.dispatch(frame("SUBAGENT_FINISHED", { subagentRunId: "sr1" }));
    const done = s.terminalEvents[s.terminalEvents.length - 1];
    expect(done.label).toContain("alex");
    expect(done.agent).toBe("alex");

    // 后端在 FINISHED 上补了 name 附加属性时也认
    s.dispatch(frame("SUBAGENT_STARTED", { subagentRunId: "sr2", name: "bob" }));
    s.dispatch(frame("SUBAGENT_FINISHED", { subagentRunId: "sr2", name: "bob" }));
    expect(s.terminalEvents[s.terminalEvents.length - 1].label).toContain("bob");
  });
});

// ============ 单一时间线：说一句 → 做一步，按发生顺序交错 ============

describe("activity timeline", () => {
  it("说明文字与其后的工具调用按发生顺序进入时间线；连续工具调用并成一组", () => {
    const s = useAguiStore();
    s.dispatch(frame("RUN_STARTED"));
    s.dispatch(frame("TEXT_MESSAGE_START", { messageId: "m1", timestamp: T0 }));
    s.dispatch(frame("TEXT_MESSAGE_CONTENT", { messageId: "m1", delta: "先创建入口" }));
    s.dispatch(frame("TEXT_MESSAGE_END", { messageId: "m1" }));
    s.dispatch(frame("TOOL_CALL_START", { toolCallId: "t1", toolCallName: "Write", timestamp: T0 + 10 }));
    s.dispatch(frame("TOOL_CALL_ARGS", { toolCallId: "t1", delta: JSON.stringify({ file_path: "index.html" }) }));
    s.dispatch(frame("CUSTOM", { name: "files.changed", value: { changed: ["index.html"] } }));
    s.dispatch(frame("TOOL_CALL_RESULT", { toolCallId: "t1", content: "ok" }));
    s.dispatch(frame("TEXT_MESSAGE_START", { messageId: "m2", timestamp: T0 + 20 }));
    s.dispatch(frame("TEXT_MESSAGE_CONTENT", { messageId: "m2", delta: "接下来是样式" }));
    s.dispatch(frame("TOOL_CALL_START", { toolCallId: "t2", toolCallName: "Write", timestamp: T0 + 30 }));
    s.dispatch(frame("TOOL_CALL_START", { toolCallId: "t3", toolCallName: "Write", timestamp: T0 + 31 }));

    const byKey = new Map(s.terminalEvents.map((e) => [e.key, e]));
    expect(
      s.activity.map((a) =>
        a.kind === "text"
          ? `text:${a.messageId}`
          : a.kind === "steps"
            ? `steps:${a.eventKeys.map((k) => byKey.get(k)?.toolCallId).join(",")}`
            : `reasoning:${a.reasoningId}`,
      ),
    ).toEqual(["text:m1", "steps:t1", "text:m2", "steps:t2,t3"]);
    // 「文件更新」与工具结果不进时间线，只进运行日志
    expect(s.terminalEvents.map((e) => [e.kind, e.inTimeline])).toEqual([
      ["run", false],
      ["tool", true],
      ["tool", false],
      ["tool_result", false],
      ["tool", true],
      ["tool", true],
    ]);
    expect(s.activity.every((a) => a.turn === 1)).toBe(true);
  });

  it("工具结果回填到对应的工具行：失败标红，而不是显示成一次正常的调用", () => {
    const s = useAguiStore();
    s.dispatch(frame("RUN_STARTED"));
    s.dispatch(frame("TOOL_CALL_START", { toolCallId: "bad", toolCallName: "Write" }));
    expect(s.terminalEvents[1].status).toBe("running");
    s.dispatch(frame("TOOL_CALL_RESULT", { toolCallId: "bad", content: "JSON parse failed", isError: true }));
    s.dispatch(frame("TOOL_CALL_START", { toolCallId: "good", toolCallName: "Write" }));
    s.dispatch(frame("TOOL_CALL_RESULT", { toolCallId: "good", content: "ok" }));
    expect(s.terminalEvents[1]).toMatchObject({ status: "error", error: "JSON parse failed" });
    expect(s.terminalEvents[3]).toMatchObject({ status: "ok" });
  });

  it("重复的 TEXT_MESSAGE_START（同 messageId）不会多出一条空消息", () => {
    const s = useAguiStore();
    s.dispatch(frame("RUN_STARTED"));
    s.dispatch(frame("TEXT_MESSAGE_START", { messageId: "m1" }));
    s.dispatch(frame("TEXT_MESSAGE_CONTENT", { messageId: "m1", delta: "hi" }));
    s.dispatch(frame("TEXT_MESSAGE_END", { messageId: "m1" }));
    s.dispatch(frame("TEXT_MESSAGE_START", { messageId: "m1" }));
    s.dispatch(frame("TEXT_MESSAGE_END", { messageId: "m1" }));
    expect(s.messages.map((m) => [m.id, m.text, m.done])).toEqual([["m1", "hi", true]]);
    expect(s.activity).toHaveLength(1);
  });

  it("重复的 TOOL_CALL_START（同 toolCallId）去重，思考块按段挂入时间线并在正文/工具开始时自动闭合", () => {
    const s = useAguiStore();
    s.dispatch(frame("RUN_STARTED", { timestamp: T0 }));
    s.dispatch(frame("REASONING_START", { messageId: "r1", timestamp: T0 + 1 }));
    s.dispatch(frame("REASONING_MESSAGE_START", { messageId: "r1", timestamp: T0 + 1 }));
    s.dispatch(frame("REASONING_MESSAGE_CONTENT", { messageId: "r1", delta: "先写入口", timestamp: T0 + 2 }));
    expect(s.reasoningActive).toBe(true);
    s.dispatch(frame("TOOL_CALL_START", { toolCallId: "t1", toolCallName: "Write", timestamp: T0 + 5 }));
    s.dispatch(frame("TOOL_CALL_START", { toolCallId: "t1", toolCallName: "Write", timestamp: T0 + 6 }));
    s.dispatch(frame("TOOL_CALL_ARGS", { toolCallId: "t1", delta: JSON.stringify({ file_path: "index.html" }) }));
    expect(s.reasoningActive).toBe(false);
    expect(s.reasonings).toHaveLength(1);
    expect(s.reasonings[0].done).toBe(true);
    expect(s.terminalEvents.filter((e) => e.toolCallId === "t1")).toHaveLength(1);
    expect(s.activity.map((a) => a.kind)).toEqual(["reasoning", "steps"]);
  });

  it("时间线按轮次归属；reset 清空", () => {
    const s = useAguiStore();
    s.dispatch(frame("RUN_STARTED"));
    s.dispatch(frame("TEXT_MESSAGE_START", { messageId: "a" }));
    s.dispatch(frame("RUN_FINISHED", { result: {} }));
    s.dispatch(frame("RUN_STARTED"));
    s.dispatch(frame("TOOL_CALL_START", { toolCallId: "t", toolCallName: "Read" }));
    expect(s.activity.map((a) => [a.kind, a.turn])).toEqual([
      ["text", 1],
      ["steps", 2],
    ]);
    s.reset();
    expect(s.activity).toEqual([]);
    expect(s.reasonings).toEqual([]);
  });
});

// ============ 实时文件列表同步（边创建边展示）============

describe("live workspace files sync", () => {
  it("normalizeWorkspacePath 规范化相对路径并过滤隐藏/越权路径", () => {
    expect(normalizeWorkspacePath("./index.html")).toBe("index.html");
    expect(normalizeWorkspacePath("src\\game\\snake.ts")).toBe("src/game/snake.ts");
    expect(normalizeWorkspacePath(" /src//app.js ")).toBe("src/app.js");
    expect(normalizeWorkspacePath(".atoms-meta.json")).toBeNull();
    expect(normalizeWorkspacePath("src/.hidden.ts")).toBeNull();
    expect(normalizeWorkspacePath("../etc/passwd")).toBeNull();
    expect(normalizeWorkspacePath("")).toBeNull();
  });

  it("mergeWorkspaceFiles 增量合并并去重排序；存在服务端快照时以快照为准", () => {
    expect(mergeWorkspaceFiles(["style.css"], ["./index.html", "style.css", "src/main.js"])).toEqual([
      "index.html",
      "src/main.js",
      "style.css",
    ]);
    expect(
      mergeWorkspaceFiles(["old.js", "index.html"], ["app.js"], ["./index.html", "app.js"]),
    ).toEqual(["app.js", "index.html"]);
  });

  it("CUSTOM files.changed 增量更新 workspaceFiles 与 filesRevision，且对连续相同文件日志去重", () => {
    const s = useAguiStore();
    s.dispatch(frame("RUN_STARTED"));
    // Write 开始时先发 changed（尚无快照）
    s.dispatch(frame("CUSTOM", { name: "files.changed", value: { changed: ["./index.html"] } }));
    expect(s.workspaceFiles).toEqual(["index.html"]);
    expect(s.filesRevision).toBe(1);

    // Write 完成后再发带完整磁盘快照的同文件事件：更新快照与 revision，但终端不重复刷同一行
    s.dispatch(
      frame("CUSTOM", {
        name: "files.changed",
        value: { changed: ["index.html"], files: ["index.html"] },
      }),
    );
    expect(s.workspaceFiles).toEqual(["index.html"]);
    expect(s.filesRevision).toBe(2);
    const fileLogs = s.terminalEvents.filter((e) => e.label === "📝 文件更新");
    expect(fileLogs).toHaveLength(1);

    // 第二个文件创建后，workspaceFiles 立即包含两个文件
    s.dispatch(
      frame("CUSTOM", {
        name: "files.changed",
        value: { changed: ["style.css"], files: ["index.html", "style.css"] },
      }),
    );
    expect(s.workspaceFiles).toEqual(["index.html", "style.css"]);
    expect(s.filesRevision).toBe(3);

    s.reset();
    expect(s.workspaceFiles).toBeNull();
    expect(s.filesRevision).toBe(0);
  });

  it("记录自动切换团队模式事件、思考归属角色与子代理交接生命周期", () => {
    const s = useAguiStore();
    s.dispatch(
      frame("RUN_STARTED", {
        mode: "team",
        escalatedFrom: "engineer",
        escalateReason: "检测到架构设计需求，已自动切换为团队模式",
      }),
    );
    expect(s.turnModes[1]).toBe("team");
    expect(s.turnEscalations[1]).toEqual({
      from: "engineer",
      to: "team",
      reason: "检测到架构设计需求，已自动切换为团队模式",
    });

    s.dispatch(frame("REASONING_START", { messageId: "r-alex", agent: "alex" }));
    s.dispatch(frame("REASONING_MESSAGE_CONTENT", { messageId: "r-alex", delta: "规划模块" }));
    expect(s.reasonings[0].agent).toBe("alex");

    s.dispatch(
      frame("SUBAGENT_STARTED", {
        subagentRunId: "sr-1",
        name: "alex",
        fromAgent: "mike",
        task: "实现前端页面",
        toolCallId: "tu-1",
      }),
    );
    const started = s.terminalEvents.find((e) => e.kind === "stage" && e.toolCallId === "tu-1");
    expect(started).toMatchObject({
      handoffTo: "alex",
      handoffFrom: "mike",
      handoffTask: "实现前端页面",
      status: "running",
      inTimeline: true,
    });

    s.dispatch(
      frame("SUBAGENT_FINISHED", {
        subagentRunId: "sr-1",
        name: "alex",
        toolCallId: "tu-1",
        isError: false,
      }),
    );
    expect(started?.status).toBe("ok");
    const finished = s.terminalEvents[s.terminalEvents.length - 1];
    expect(finished.inTimeline).toBe(false);
    expect(finished.label).toContain("alex");

    s.reset();
    expect(s.turnModes).toEqual({});
    expect(s.turnEscalations).toEqual({});
  });
});

