import { describe, expect, it } from "vitest";

import {
  SLIDE_TEMPLATES,
  SLIDE_TEMPLATE_CATEGORIES,
  filterSlideTemplates,
} from "./templates";

describe("slide templates", () => {
  it("exposes 全部 plus category filters and non-empty templates", () => {
    expect(SLIDE_TEMPLATE_CATEGORIES[0]).toBe("全部");
    expect(SLIDE_TEMPLATES.length).toBeGreaterThanOrEqual(8);
  });

  it("filters templates by category cleanly", () => {
    expect(filterSlideTemplates(SLIDE_TEMPLATES, "全部")).toHaveLength(SLIDE_TEMPLATES.length);

    const biz = filterSlideTemplates(SLIDE_TEMPLATES, "商务");
    expect(biz.length).toBeGreaterThan(0);
    expect(biz.every((t) => t.category === "商务")).toBe(true);

    const creative = filterSlideTemplates(SLIDE_TEMPLATES, "创意");
    expect(creative.length).toBe(2);
    expect(creative.every((t) => t.category === "创意")).toBe(true);
  });
});
