import type { ChatMessage } from "./stores/agui";

export interface UserEntry {
  key: number;
  text: string;
  /** 所属轮次（1 起）；缺省时按出现顺序回退配对 */
  turn?: number;
}

export interface ChatRow {
  kind: "user" | "assistant";
  key: string;
  text: string;
  agent?: string;
  streaming?: boolean;
}

/**
 * 把"用户消息 + 助手消息"组装成按轮次分组的展示序列。
 *
 * 不能按数组下标配对（评审 I4）：一轮可能产出多条助手文本消息（工具循环的
 * 每次模型调用、Team 模式的每个子代理），也可能一条都没有（失败/取消/待发）。
 * 正确做法是每条助手消息带 turn 编号（RUN_STARTED 自增），用户条目也带 turn。
 */
export function buildChatRows(userEntries: UserEntry[], messages: ChatMessage[]): ChatRow[] {
  const rows: ChatRow[] = [];
  const orphan: ChatMessage[] = [];
  const maxUserTurn = userEntries.reduce(
    (m, e, i) => Math.max(m, e.turn ?? i + 1),
    0,
  );
  const maxMsgTurn = messages.reduce((m, x) => Math.max(m, x.turn || 0), 0);
  const maxTurn = Math.max(maxUserTurn, maxMsgTurn);

  for (let turn = 1; turn <= maxTurn; turn++) {
    const entry = userEntries.find((e, i) => (e.turn ?? i + 1) === turn);
    if (entry) {
      rows.push({ kind: "user", key: "u" + entry.key, text: entry.text });
    }
    for (const m of messages) {
      if (m.turn === turn) {
        rows.push({
          kind: "assistant",
          key: m.id,
          text: m.text,
          agent: m.agent,
          streaming: !m.done,
        });
      }
    }
  }
  for (const m of messages) {
    if (!m.turn) {
      orphan.push(m);
    }
  }
  for (const m of orphan) {
    rows.push({ kind: "assistant", key: m.id, text: m.text, agent: m.agent, streaming: !m.done });
  }
  return rows;
}
