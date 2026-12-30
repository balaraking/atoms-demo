import { describe, expect, it } from "vitest";
import { createSSRApp } from "vue";
import { renderToString } from "vue/server-renderer";

import ProjectTitle from "./ProjectTitle.vue";

function renderTitle(props: { title: string; loading: boolean; summarizing?: boolean }): Promise<string> {
  return renderToString(createSSRApp(ProjectTitle, props));
}

describe("ProjectTitle", () => {
  it("项目名渲染为静态标题，不含可点击元素", async () => {
    // 顶栏标题曾包在一个跳回首页的按钮里（与旁边的 Logo 按钮重复），右侧的下拉
    // 箭头看着像项目切换菜单却从未实现——点标题不应离开当前项目。
    const html = await renderTitle({ title: "请使用 React 生成一个可直接运行的应用", loading: false });
    expect(html).toMatch(/<h1[^>]*>请使用 React 生成一个可直接运行的应用<\/h1>/);
    expect(html).not.toMatch(/<(?:button|a)[\s>]/);
  });

  it("加载中不渲染标题", async () => {
    // 是否出标题只看 loading：项目加载完成前，页面传入的只是“加载中…”这类兜底文案。
    const html = await renderTitle({ title: "加载中…", loading: true });
    expect(html).not.toContain("<h1");
  });

  it("标题生成期间照常显示项目名，不显示“生成标题中”", async () => {
    // 标题在后台静默生成：等待期间顶栏照常显示项目名，标题出来后原位替换。
    // 这里曾显示“AI 生成标题中…”。
    const html = await renderTitle({ title: "新项目", loading: false, summarizing: true });
    expect(html).toMatch(/<h1[^>]*>新项目<\/h1>/);
    expect(html).not.toContain("生成标题中");
  });
});
