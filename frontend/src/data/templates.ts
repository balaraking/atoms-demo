import tplBespokeTailorImg from "../assets/showcase/tpl-bespoke-tailor.jpg";
import tplCheeseShopImg from "../assets/showcase/tpl-cheese-shop.jpg";
import tplLakesideSaunaImg from "../assets/showcase/tpl-lakeside-sauna.jpg";
import tplPetCareImg from "../assets/showcase/tpl-pet-care.jpg";
import tplPlanetariumImg from "../assets/showcase/tpl-planetarium.jpg";
import tplPrintStudioImg from "../assets/showcase/tpl-print-studio.jpg";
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

export interface TemplateAttachment {
  id: string;
  title: string;
  image: string;
}

export interface ShowcaseTemplate {
  id: string;
  title: string;
  description: string;
  category: string;
  image: string;
  mode: Mode;
  prompt: string;
}

/** 首页「模板」精选视觉模板：选中后将参考图片与提示词一并填入上方输入框。 */
export const SHOWCASE_TEMPLATES: ShowcaseTemplate[] = [
  {
    id: "pet-care",
    title: "宠物护理与必备用品",
    description: "暖奶油三栏社论式品牌官网，适合高端宠物洗护与精选商城",
    category: "品牌电商",
    image: tplPetCareImg,
    mode: "engineer",
    prompt:
      "参考「宠物护理与必备用品」视觉风格，设计一个高端宠物洗护与用品品牌官网：顶部浅奶油色导航栏，首屏采用左犬右猫、中间暖黄衬线大标题与探索按钮的三栏构图，下方包含精选营养/洗护商品网格、门店预约表单与品牌故事区。",
  },
  {
    id: "bespoke-tailor",
    title: "量身定制服装",
    description: "酒红丝绒感高级定制工坊页面，凸显工艺细节与预约量体",
    category: "时尚定制",
    image: tplBespokeTailorImg,
    mode: "engineer",
    prompt:
      "参考「量身定制服装」视觉风格，设计一个高级手工定制成衣工坊官网：深酒红色主视觉搭配象牙白衬线大标题，突出面料甄选、手工打版与三次试穿工艺三栏介绍，并包含面料图库展示和在线预约量体弹窗。",
  },
  {
    id: "city-planetarium",
    title: "城市天文馆",
    description: "午夜星图与极细星座几何线条，适合球幕影院与科普展馆",
    category: "文化展馆",
    image: tplPlanetariumImg,
    mode: "engineer",
    prompt:
      "参考「城市天文馆」视觉风格，设计一个现代城市天文馆官网：深空午夜蓝背景搭配底部星座放射线几何图案，顶部胶囊导航栏，首屏展示今日球幕放映预告与购票入口，下方提供场次排期筛选、展览导览与观星活动日历。",
  },
  {
    id: "print-studio",
    title: "设计与印刷工作室",
    description: "孔版叠印撞色排版与瑞士网格，适合创意工作室与作品集",
    category: "创意机构",
    image: tplPrintStudioImg,
    mode: "engineer",
    prompt:
      "参考「设计与印刷工作室」视觉风格，设计一个 Risograph 创意印刷与平面设计工作室官网：暖燕麦纸张纹理底色搭配钴蓝与珊瑚粉叠印动感大标题，提供作品集分类画廊、印刷工艺与纸张选择表以及项目合作询价单。",
  },
  {
    id: "cheese-shop",
    title: "手工奶酪店",
    description: "极简画廊留白配错层大图摄影，呈现农庄熟成风味与选购体验",
    category: "生活方式",
    image: tplCheeseShopImg,
    mode: "engineer",
    prompt:
      "参考「手工奶酪店」视觉风格，设计一个农庄手工熟成奶酪品牌官网：干净浅灰白背景配极细黑体大标题，首屏错层展示石窖熟成奶酪摄影卡片，下方包含风味强度筛选、奶酪礼盒搭配推荐与迷你购物车抽屉。",
  },
  {
    id: "lakeside-sauna",
    title: "湖畔桑拿木屋",
    description: "北欧晨雾湖景氛围感官网，支持疗愈体验介绍与按日预约",
    category: "文旅度假",
    image: tplLakesideSaunaImg,
    mode: "engineer",
    prompt:
      "参考「湖畔桑拿木屋」视觉风格，设计一个北欧湖畔木屋桑拿疗愈营地官网：全屏晨雾松林与暖光木屋摄影首屏，优雅白色衬线标题配陶土红预约按钮，下方展示热冷循环仪式流程、不同时段门票预约与交通到达指南。",
  },
];

export function buildTemplateSubmissionMessage(
  prompt: string,
  attachment: TemplateAttachment | null,
): string {
  const trimmed = prompt.trim();
  if (!attachment) return trimmed;
  if (trimmed.includes(attachment.title)) return trimmed;
  return `【参考模板：${attachment.title}】\n${trimmed}`;
}
