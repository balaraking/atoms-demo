import { describe, expect, it } from "vitest";

import { buildChatRows } from "./chatRows";
import type { ChatMessage } from "./stores/agui";

function msg(id: string, turn: number, text = id): ChatMessage {
  return { id, agent: "", text, done: true, turn };
}

describe("buildChatRows", () => {
  it("I4: 每轮 2 条助手消息时按轮分组，不按数组下标错配", () => {
    const rows = buildChatRows(
      [
        { key: 1, text: "第一轮", turn: 1 },
        { key: 2, text: "第二轮", turn: 2 },
      ],
      [msg("m1a", 1), msg("m1b", 1), msg("m2a", 2)],
    );
    expect(rows.map((r) => (r.kind === "user" ? `u:${r.text}` : `a:${r.key}`))).toEqual([
      "u:第一轮",
      "a:m1a",
      "a:m1b",
      "u:第二轮",
      "a:m2a",
    ]);
  });

  it("I4: 零消息的轮次（失败/取消/待发）仍显示用户气泡，后续不错位", () => {
    const rows = buildChatRows(
      [
        { key: 1, text: "没回复的一轮", turn: 1 },
        { key: 2, text: "正常一轮", turn: 2 },
      ],
      [msg("m2a", 2)],
    );
    expect(rows.map((r) => (r.kind === "user" ? `u:${r.text}` : `a:${r.key}`))).toEqual([
      "u:没回复的一轮",
      "u:正常一轮",
      "a:m2a",
    ]);
  });

  it("I4: 实时发送中的待发轮（turn = 当前轮数+1，尚无消息）", () => {
    const rows = buildChatRows([{ key: 9, text: "刚发出的", turn: 3 }], [msg("m1", 1), msg("m2", 2)]);
    // 待发消息属于第 3 轮：按时间顺序排在前面两轮之后
    expect(rows.map((r) => (r.kind === "user" ? `u:${r.text}` : `a:${r.key}`))).toEqual([
      "a:m1",
      "a:m2",
      "u:刚发出的",
    ]);
  });

  it("I4: 没有 turn 信息的用户条目按顺序回退配对；孤立助手消息附在末尾", () => {
    const rows = buildChatRows([{ key: 1, text: "u1" }, { key: 2, text: "u2" }], [
      msg("orphan", 0),
      msg("m1", 1),
    ]);
    const kinds = rows.map((r) => r.kind);
    expect(kinds[0]).toBe("user");
    expect(rows[rows.length - 1].key).toBe("orphan");
  });
});
