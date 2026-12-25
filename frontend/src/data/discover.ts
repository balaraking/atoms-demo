import discover2048Img from "../assets/showcase/discover-2048.jpg";
import discoverFlinkImg from "../assets/showcase/discover-flink.jpg";
import type { Mode } from "../types";

export interface DiscoverItem {
  id: string;
  /** 后端预置 id：克隆时按它从数据库取预置源码（见 backend/seed/presets/） */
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
}

/** 首页「发现」展示的 2 个精选作品，作者统一为 atoms；克隆直接得到带完整源码的独立项目。 */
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
  },
];

export function findDiscoverItem(id: string): DiscoverItem | null {
  return DISCOVER_ITEMS.find((item) => item.id === id) ?? null;
}
