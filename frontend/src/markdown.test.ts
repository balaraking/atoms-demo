import { describe, expect, it } from "vitest";

import { renderMarkdown } from "./markdown";

describe("renderMarkdown", () => {
  it("渲染标题、粗体、行内代码、列表与代码块（助手最终总结是 Markdown）", () => {
    const html = renderMarkdown(
      [
        "## 项目结构",
        "",
        "**其他**：顶部导航",
        "",
        "- `index.html` 入口",
        "",
        "```",
        ".",
        "├── index.html",
        "```",
      ].join("\n"),
    );
    expect(html).toContain("<h2>项目结构</h2>");
    expect(html).toContain("<strong>其他</strong>");
    expect(html).toContain("<code>index.html</code>");
    expect(html).toContain("<li>");
    expect(html).toContain("<pre><code>.\n├── index.html</code></pre>");
    expect(html).not.toContain("```");
    expect(html).not.toContain("**");
  });

  it("先转义再渲染：模型输出里的 HTML 不会被执行", () => {
    const html = renderMarkdown('<img src=x onerror="alert(1)"> **b**');
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;img");
    expect(html).toContain("<strong>b</strong>");
  });

  it("普通短句原样输出（逐步说明不是 Markdown 重排的对象）", () => {
    expect(renderMarkdown("先创建入口 index.html：")).toBe(
      "<p>先创建入口 index.html：</p>",
    );
  });

  it("将正文里的官方 @成员 渲染为蓝色提及标签，但忽略行内代码与围栏代码块", () => {
    const html = renderMarkdown(
      "请先梳理首版功能范围。 @emma\n\n随后交由 @Alex 实现，代码里的 `@alex` 不应转换。\n\n```js\n// @Mike\n```",
    );
    expect(html).toContain('<span class="atoms-mention">@ Emma</span>');
    expect(html).toContain('<span class="atoms-mention">@ Alex</span>');
    expect(html).toContain("<code>@alex</code>");
    expect(html).toContain("<pre><code>// @Mike</code></pre>");
  });
});
