import { AGENTS, type AgentProfile } from "./data/agents";

export interface ActiveMention {
  /** `@` 字符在输入文本中的起始下标 */
  start: number;
  /** 光标位置（替换终点，不含） */
  end: number;
  /** `@` 后面紧跟的查询词 */
  query: string;
}

/**
 * 识别光标前是否存在正在输入的 `@mention`。
 * 排除邮箱等词内 `@`（要求 `@` 位于开头，或前面是空白/常见中文标点）。
 */
export function findActiveMention(text: string, caret: number): ActiveMention | null {
  const safeCaret = Math.max(0, Math.min(caret, text.length));
  const before = text.slice(0, safeCaret);
  const atIndex = before.lastIndexOf("@");
  if (atIndex === -1) return null;

  if (atIndex > 0) {
    const prev = before[atIndex - 1];
    if (!/[\s,，。；;、：:（(【\[]/.test(prev)) {
      return null;
    }
  }

  const query = before.slice(atIndex + 1);
  // 含空白或换行说明已经结束了 @ 触发
  if (/[\s\r\n]/.test(query)) return null;
  if (query.length > 24) return null;

  return { start: atIndex, end: safeCaret, query };
}

/** 按 id / 英文名 / 中文职位 / 职责关键词过滤可用成员（姓名与职位命中优先于简介命中） */
export function filterMentionAgents(
  query: string,
  agents: readonly AgentProfile[] = AGENTS,
): AgentProfile[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...agents];
  const scored: { agent: AgentProfile; rank: number; order: number }[] = [];
  agents.forEach((a, order) => {
    const id = a.id.toLowerCase();
    const name = a.name.toLowerCase();
    const role = a.role.toLowerCase();
    const summary = a.summary.toLowerCase();
    let rank = -1;
    if (id.startsWith(q) || name.startsWith(q)) rank = 0;
    else if (id.includes(q) || name.includes(q)) rank = 1;
    else if (role.includes(q)) rank = 2;
    else if (summary.includes(q)) rank = 3;
    if (rank >= 0) scored.push({ agent: a, rank, order });
  });
  scored.sort((a, b) => a.rank - b.rank || a.order - b.order);
  return scored.map((s) => s.agent);
}

/** 把活跃的 `@query` 替换成 `@agentId `，并返回新的文本与光标位置 */
export function applyMention(
  text: string,
  mention: ActiveMention,
  agentId: string,
): { text: string; caret: number } {
  const insertion = `@${agentId} `;
  const prefix = text.slice(0, mention.start);
  const suffix = text.slice(mention.end);
  const nextSuffix = suffix.startsWith(" ") ? suffix.slice(1) : suffix;
  return {
    text: prefix + insertion + nextSuffix,
    caret: prefix.length + insertion.length,
  };
}
