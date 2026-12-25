import { describe, expect, it } from "vitest";

import { buildCloneProjectPayload, DISCOVER_ITEMS, findDiscoverItem } from "./discover";
import { buildTemplateSubmissionMessage, SHOWCASE_TEMPLATES } from "./templates";

describe("Discover showcase data", () => {
  it("包含 2 个作者为 atoms 的精选作品，并均带 presetId 与封面图", () => {
    expect(DISCOVER_ITEMS).toHaveLength(2);
    for (const item of DISCOVER_ITEMS) {
      expect(item.author).toBe("atoms");
      expect(item.presetId).toBeTruthy();
      expect(item.coverImage).toBeTruthy();
      expect(item.clonePrompt.length).toBeGreaterThan(20);
    }
  });

  it("findDiscoverItem 按 id 查找作品，不存在返回 null", () => {
    expect(findDiscoverItem("discover-2048")?.title).toContain("小游戏");
    expect(findDiscoverItem("unknown-id")).toBeNull();
  });

  it("buildCloneProjectPayload 去掉末尾标点并生成克隆项目名", () => {
    const payload = buildCloneProjectPayload(DISCOVER_ITEMS[0], "claude-sonnet-4-6");
    expect(payload).toEqual({
      name: "帮我生成一个小游戏（克隆）",
      mode: "engineer",
      model: "claude-sonnet-4-6",
    });
  });
});

describe("Templates showcase data", () => {
  it("每个模板都包含标题、参考图片与可用提示词", () => {
    expect(SHOWCASE_TEMPLATES.length).toBeGreaterThanOrEqual(6);
    for (const tpl of SHOWCASE_TEMPLATES) {
      expect(tpl.title.trim().length).toBeGreaterThan(0);
      expect(tpl.image).toBeTruthy();
      expect(tpl.prompt.trim().length).toBeGreaterThan(20);
    }
  });

  it("buildTemplateSubmissionMessage 在未包含模板名时补充参考模板标记，已有时不重复拼接", () => {
    const att = { id: "pet-care", title: "宠物护理与必备用品", image: "/img.jpg" };
    expect(buildTemplateSubmissionMessage("帮我做个宠物店网站", att)).toBe(
      "【参考模板：宠物护理与必备用品】\n帮我做个宠物店网站",
    );
    expect(
      buildTemplateSubmissionMessage("参考「宠物护理与必备用品」视觉风格做一个官网", att),
    ).toBe("参考「宠物护理与必备用品」视觉风格做一个官网");
    expect(buildTemplateSubmissionMessage("  普通输入  ", null)).toBe("普通输入");
  });
});
