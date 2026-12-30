import { describe, expect, it } from "vitest";
import { createSSRApp } from "vue";
import { renderToString } from "vue/server-renderer";
import { createPinia } from "pinia";
import { createMemoryHistory, createRouter } from "vue-router";

import Sidebar from "./Sidebar.vue";
import type { Project } from "../types";

function makeProject(overrides: Partial<Project> = {}): Project {
  return {
    id: "p-1",
    workspace_id: "ws-1",
    name: "新项目",
    mode: "engineer",
    model: null,
    favorited: false,
    auto_title: true,
    has_preview: false,
    created_at: "2026-12-30T00:00:00Z",
    updated_at: "2026-12-30T00:00:00Z",
    ...overrides,
  };
}

function renderSidebar(projects: Project[]): Promise<string> {
  const app = createSSRApp(Sidebar, { activeNav: "home", projects, gateway: null });
  app.use(createPinia());
  app.use(
    createRouter({
      history: createMemoryHistory(),
      routes: [{ path: "/", component: { render: () => null } }],
    }),
  );
  return renderToString(app);
}

describe("Sidebar", () => {
  it("标题尚未生成的项目显示占位项目名，不显示“生成标题中”", async () => {
    // 标题在后台静默生成：等待期间最近项目列表照常显示项目名，标题出来后原位替换。
    // 这里曾显示“AI 生成标题中…”。
    const html = await renderSidebar([makeProject({ auto_title: true })]);

    expect(html).toContain("新项目");
    expect(html).not.toContain("生成标题中");
  });
});
