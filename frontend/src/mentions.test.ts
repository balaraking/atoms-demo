import { describe, expect, it } from "vitest";

import { AGENTS } from "./data/agents";
import { applyMention, filterMentionAgents, findActiveMention } from "./mentions";

describe("findActiveMention", () => {
  it("识别句首和空格后的 @ 触发词", () => {
    expect(findActiveMention("@", 1)).toEqual({ start: 0, end: 1, query: "" });
    expect(findActiveMention("@ir", 3)).toEqual({ start: 0, end: 3, query: "ir" });
    expect(findActiveMention("请 @sarah 看下首页", 8)).toEqual({ start: 2, end: 8, query: "sarah" });
  });

  it("忽略邮箱中的 @ 和已经带空格的提及", () => {
    expect(findActiveMention("contact test@example.com", 20)).toBeNull();
    expect(findActiveMention("@alex 帮我写个按钮", 10)).toBeNull();
  });

  it("支持中文标点后直接输入 @", () => {
    expect(findActiveMention("先做调研，@ir", 8)).toEqual({ start: 5, end: 8, query: "ir" });
  });
});

describe("filterMentionAgents", () => {
  it("空查询返回全部 8 位成员", () => {
    expect(filterMentionAgents("")).toHaveLength(8);
    expect(AGENTS.map((a) => a.id)).toEqual([
      "mike",
      "emma",
      "bob",
      "alex",
      "david",
      "sarah",
      "adrian",
      "iris",
    ]);
  });

  it("支持按英文名、中文职位和职责关键词筛选", () => {
    expect(filterMentionAgents("ir").map((a) => a.id)).toEqual(["iris"]);
    expect(filterMentionAgents("seo").map((a) => a.id)).toEqual(["sarah"]);
    expect(filterMentionAgents("广告").map((a) => a.id)).toEqual(["adrian"]);
    expect(filterMentionAgents("数据").map((a) => a.id)).toEqual(["david", "bob"]);
  });
});

describe("applyMention", () => {
  it("把 @query 替换为 @agentId 并更新光标位置", () => {
    const res = applyMention("帮我叫 @em 梳理需求", { start: 4, end: 7, query: "em" }, "emma");
    expect(res.text).toBe("帮我叫 @emma 梳理需求");
    expect(res.caret).toBe(10);
  });
});
