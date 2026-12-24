import type { SlideStyleId } from "./home";

export type SlideTemplateCategory =
  | "全部"
  | "商务"
  | "市场营销"
  | "教育"
  | "作品集"
  | "信息图表"
  | "极简"
  | "创意";

export type SlideVisualVariant =
  | "swiss-minimal"
  | "business-growth"
  | "product-launch"
  | "photo-portfolio"
  | "academic-thesis"
  | "data-infographic"
  | "creative-event"
  | "travel-itinerary";

export interface SlideTemplateItem {
  id: string;
  title: string;
  subtitle: string;
  category: Exclude<SlideTemplateCategory, "全部">;
  pagesLabel: string;
  style: SlideStyleId;
  variant: SlideVisualVariant;
  prompt: string;
}

export const SLIDE_TEMPLATE_CATEGORIES: readonly SlideTemplateCategory[] = [
  "全部",
  "商务",
  "市场营销",
  "教育",
  "作品集",
  "信息图表",
  "极简",
  "创意",
];

export const SLIDE_TEMPLATES: readonly SlideTemplateItem[] = [
  {
    id: "tpl-minimal-clean",
    title: "简洁极简风幻灯片",
    subtitle: "留白克制、版式利落，适合产品介绍与个人汇报",
    category: "极简",
    pagesLabel: "8 页结构",
    style: "minimal",
    variant: "swiss-minimal",
    prompt:
      "制作一份 8 页简洁极简风格的主题汇报幻灯片：包含封面、核心观点、三大要点对比、关键数据页、案例展示、行动路线图与致谢页，整体采用大留白与清晰排版层级。",
  },
  {
    id: "tpl-business-review",
    title: "年度业务复盘与增长报告",
    subtitle: "KPI 趋势、业务拆解与下季度规划一目了然",
    category: "商务",
    pagesLabel: "10 页结构",
    style: "business",
    variant: "business-growth",
    prompt:
      "制作一份 10 页年度业务复盘与增长规划汇报幻灯片，面向管理层：包含核心业绩总览、季度营收趋势、重点项目里程碑、问题复盘与下一阶段增长策略。",
  },
  {
    id: "tpl-marketing-launch",
    title: "新品发布与市场推广方案",
    subtitle: "定位主张、卖点拆解与全渠道传播节奏",
    category: "市场营销",
    pagesLabel: "9 页结构",
    style: "business",
    variant: "product-launch",
    prompt:
      "制作一份 9 页新品发布与市场推广演示文稿：涵盖市场洞察、目标受众画像、产品核心价值主张、竞品差异对比、三阶段传播节奏与预期转化目标。",
  },
  {
    id: "tpl-gray-portfolio",
    title: "灰色极简摄影与设计作品集",
    subtitle: "画册级视觉构图，突出作品细节与项目叙述",
    category: "作品集",
    pagesLabel: "8 页结构",
    style: "minimal",
    variant: "photo-portfolio",
    prompt:
      "制作一份 8 页灰色极简风格的摄影与设计作品集演示文稿：包含个人简介、设计理念、3 个代表作品案例（背景、过程、成果）、合作品牌与联系方式。",
  },
  {
    id: "tpl-academic-defense",
    title: "课程教学与学术论文答辩",
    subtitle: "研究背景、方法论架构与实验结论严谨呈现",
    category: "教育",
    pagesLabel: "10 页结构",
    style: "academic",
    variant: "academic-thesis",
    prompt:
      "制作一份 10 页学术论文答辩演示文稿：包含研究背景与问题定义、文献综述、核心研究方法与模型架构、实验结果分析、创新点总结与未来展望。",
  },
  {
    id: "tpl-data-infographic",
    title: "行业趋势与数据洞察信息图",
    subtitle: "多维数据对比、比例条与关键指标视觉化",
    category: "信息图表",
    pagesLabel: "8 页结构",
    style: "business",
    variant: "data-infographic",
    prompt:
      "制作一份 8 页行业趋势与数据洞察信息图幻灯片：聚焦市场规模变化、用户行为迁移、细分赛道占比、核心驱动因素与未来三年趋势预测。",
  },
  {
    id: "tpl-creative-event",
    title: "现代简约创意活动策划",
    subtitle: "主题概念、流程亮点与视觉氛围完整呈现",
    category: "创意",
    pagesLabel: "8 页结构",
    style: "festive",
    variant: "creative-event",
    prompt:
      "制作一份 8 页现代简约风格的创意线下活动策划演示：包含活动主题概念、受众体验亮点、空间与视觉设计、当日流程时间表、合作权益与传播预热计划。",
  },
  {
    id: "tpl-travel-itinerary",
    title: "深度旅行与文化行程演示",
    subtitle: "每日路线、风光亮点与行前贴士清晰编排",
    category: "创意",
    pagesLabel: "9 页结构",
    style: "minimal",
    variant: "travel-itinerary",
    prompt:
      "制作一份 9 页深度旅行行程规划演示文稿（例如冬季阿勒泰 7 天深度游）：包含路线总览、每日行程安排、核心景点与摄影机位、交通住宿建议与装备清单。",
  },
];

export function filterSlideTemplates(
  templates: readonly SlideTemplateItem[],
  category: SlideTemplateCategory,
): SlideTemplateItem[] {
  if (category === "全部") return [...templates];
  return templates.filter((item) => item.category === category);
}
