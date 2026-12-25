import discover2048Img from "../assets/showcase/discover-2048.jpg";
import discoverFlinkImg from "../assets/showcase/discover-flink.jpg";
import type { Mode } from "../types";

export interface DiscoverItem {
  id: string;
  /** 预置源码标识：后续接入后端预置代码克隆时可按此字段加载对应模板仓库 */
  presetId: string;
  title: string;
  category: string;
  author: string;
  authorInitial: string;
  views: number;
  clones: number;
  coverImage: string;
  description: string;
  mode: Mode;
  /** 后端尚未接预置源码前的兜底克隆提示词 */
  clonePrompt: string;
}

/** 首页「发现」展示的 2 个精选作品，作者统一为 atoms，点击进入详情页可克隆。 */
export const DISCOVER_ITEMS: DiscoverItem[] = [
  {
    id: "discover-2048",
    presetId: "preset-2048-game",
    title: "帮我生成一个小游戏。",
    category: "小游戏",
    author: "atoms",
    authorInitial: "A",
    views: 296,
    clones: 12,
    coverImage: discover2048Img,
    description: "把数字叠到 2048：暖米色点阵纸质感界面，支持方向键、WASD、触屏滑动、撤销一步与最高分本地记录。",
    mode: "engineer",
    clonePrompt:
      "帮我生成一个极简高质感的 2048 数字合并小游戏：暖米色点阵背景，左侧展示粗体「把数字叠到 2048」标题、得分/最高分/步数统计卡片以及新开一局与撤销按钮，右侧为深咖色圆角 4x4 棋盘，支持方向键、WASD 与触屏滑动操作，合并时带平滑弹性动画。",
  },
  {
    id: "discover-flink",
    presetId: "preset-flink-atlas",
    title: "Flink 流处理交互学习手册",
    category: "学习工具",
    author: "atoms",
    authorInitial: "A",
    views: 279,
    clones: 8,
    coverImage: discoverFlinkImg,
    description: "面向流计算工程师的交互式学习手册，内置 Source → KeyBy → State → Sink 数据流图与可调参数实验室。",
    mode: "engineer",
    clonePrompt:
      "帮我生成一个 Flink 流处理交互式学习手册网站：顶部清爽导航栏与搜索框，主视觉采用深海蓝卡片配实时数据流节点拓扑图（Data Source → Processing → Transformation/Enrichment → Sink），下方提供分章节学习卡片、阅读进度条与可交互的窗口/水位线参数实验面板。",
  },
];

export function findDiscoverItem(id: string): DiscoverItem | null {
  return DISCOVER_ITEMS.find((item) => item.id === id) ?? null;
}

export function buildCloneProjectPayload(
  item: DiscoverItem,
  model: string | null,
): { name: string; mode: Mode; model: string | null } {
  const baseName = item.title.replace(/[。！!]+$/g, "").trim() || "克隆项目";
  return {
    name: `${baseName}（克隆）`,
    mode: item.mode,
    model,
  };
}
