import { describe, expect, it } from "vitest";

import { projectPath } from "./projectPath";

describe("projectPath", () => {
  it("幻灯片项目打开 /s/:id", () => {
    expect(projectPath({ id: "abc", mode: "slides" })).toBe("/s/abc");
  });

  it.each(["engineer", "team"] as const)("普通项目 %s 打开 /w/:id", (mode) => {
    expect(projectPath({ id: "abc", mode })).toBe("/w/abc");
  });
});
