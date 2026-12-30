import { describe, expect, it } from "vitest";
import { createSSRApp } from "vue";
import { renderToString } from "vue/server-renderer";

import ShimmerImage from "./ShimmerImage.vue";

async function renderWrapper(wrapperClass: string): Promise<{ wrapperClasses: string[]; placeholderClasses: string[] }> {
  const html = await renderToString(
    createSSRApp(ShimmerImage, { src: "/avatar.png", alt: "Alex", wrapperClass }),
  );
  return {
    wrapperClasses: classesOf(html),
    placeholderClasses: classesOf(html.match(/<span aria-hidden="true"[^>]*>/)?.[0] ?? ""),
  };
}

function classesOf(tag: string): string[] {
  const match = /class="([^"]*)"/.exec(tag);
  return match ? match[1].split(/\s+/) : [];
}

describe("ShimmerImage", () => {
  it("自定义容器样式不带 relative 时，容器自身仍是定位元素", async () => {
    // 占位层与加载失败态都是 absolute inset-0，以最近的定位祖先为基准。
    // 容器若不是定位元素，一个 28px 头像的占位层会撑满外层的定位容器——
    // 聊天列表里没加载的头像就这样把整个对话区域盖成一片空白。
    const { wrapperClasses } = await renderWrapper("w-7 h-7 rounded-full overflow-hidden");
    expect(wrapperClasses).toEqual(expect.arrayContaining(["block", "relative"]));
  });

  it("图片加载前渲染占位层，占位层铺满容器", async () => {
    const { wrapperClasses, placeholderClasses } = await renderWrapper("w-7 h-7 rounded-full");
    expect(wrapperClasses).toEqual(expect.arrayContaining(["relative"]));
    expect(placeholderClasses).toEqual(expect.arrayContaining(["absolute", "inset-0"]));
  });
});
