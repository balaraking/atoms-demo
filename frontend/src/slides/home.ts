/** 首页「幻灯片状态」用到的文案与首条消息拼装。 */

export type SlideStyleId = "minimal" | "business" | "festive" | "academic";

export const SLIDE_STYLES: { id: SlideStyleId; label: string }[] = [
  { id: "minimal", label: "极简" },
  { id: "business", label: "商务" },
  { id: "festive", label: "节日" },
  { id: "academic", label: "学术" },
];

export const SLIDES_HEADLINE = "你想创建什么样的幻灯片？";
export const SLIDES_PLACEHOLDER = "描述你的演示、受众和重点内容。";
export const VIDEO_NOTICE = "视频功能将在后期支持";

/** 幻灯片项目的首条消息：用户文字 +（选了风格时）一行风格偏好。 */
export function buildSlidesFirstMessage(text: string, style: SlideStyleId | null): string {
  const body = text.trim();
  const label = style ? SLIDE_STYLES.find((s) => s.id === style)?.label : undefined;
  return label ? `${body}\n\n视觉风格偏好：${label}` : body;
}
