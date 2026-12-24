import type { Mode } from "../types";

/** 输入框下方快捷按钮的图标种类。 */
export type ChipIcon = "slides" | "game" | "video";

export interface StarterChip {
  id: string;
  label: string;
  icon: ChipIcon;
  /** 点击后填入输入框的提示词（幻灯片、视频不使用） */
  prompt: string;
  mode: Mode;
}

/**
 * 首页快捷按钮，顺序即展示顺序。
 * - slides：切换首页到幻灯片状态
 * - video：提示后期支持
 */
export const STARTER_CHIPS: StarterChip[] = [
  { id: "slides", label: "幻灯片", icon: "slides", prompt: "", mode: "engineer" },
  {
    id: "game",
    label: "游戏",
    icon: "game",
    prompt: "做一个贪吃蛇小游戏：方向键控制，吃到食物加分并逐渐加速，撞墙或撞到自己结束，显示得分与最高分，支持重新开始。",
    mode: "engineer",
  },
  { id: "video", label: "视频", icon: "video", prompt: "", mode: "engineer" },
];

export type TemplateAccent = "blue" | "emerald" | "amber" | "violet" | "rose" | "slate";

export interface ShowcaseTemplate {
  id: string;
  title: string;
  description: string;
  category: string;
  accent: TemplateAccent;
  mode: Mode;
  prompt: string;
}

/** 首页「发现 / 模板」里的起步提示词。 */
export const SHOWCASE_TEMPLATES: ShowcaseTemplate[] = [
  {
    id: "todo",
    title: "待办清单",
    description: "增删改查、完成状态、本地统计",
    category: "效率工具",
    accent: "blue",
    mode: "engineer",
    prompt:
      "做一个待办清单应用：可以添加、编辑、删除和勾选完成待办事项，支持按全部 / 进行中 / 已完成筛选，顶部显示完成进度。",
  },
  {
    id: "pomodoro",
    title: "番茄钟",
    description: "25 分钟专注计时与休息提醒",
    category: "效率工具",
    accent: "emerald",
    mode: "engineer",
    prompt:
      "做一个番茄钟应用：25 分钟专注与 5 分钟休息交替计时，可以开始、暂停和重置，显示当前处于专注还是休息阶段，并记录今天完成的番茄数。",
  },
  {
    id: "portfolio",
    title: "个人作品集",
    description: "首页、作品列表与联系方式的展示页",
    category: "作品集",
    accent: "violet",
    mode: "engineer",
    prompt:
      "做一个个人作品集网页：包含个人简介、作品列表（卡片展示，点击查看详情）和联系方式，页面带有滚动过渡动画。",
  },
];
