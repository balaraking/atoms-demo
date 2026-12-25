import avatar0 from "../assets/games/avatars/avatar-0.png";
import avatar1 from "../assets/games/avatars/avatar-1.png";
import avatar2 from "../assets/games/avatars/avatar-2.png";
import avatar3 from "../assets/games/avatars/avatar-3.png";
import avatar4 from "../assets/games/avatars/avatar-4.png";
import avatar5 from "../assets/games/avatars/avatar-5.png";
import avatar6 from "../assets/games/avatars/avatar-6.png";
import avatar7 from "../assets/games/avatars/avatar-7.png";
import pirateGalleonImg from "../assets/games/pirate-galleon.jpg";
import pocketSoccerImg from "../assets/games/pocket-soccer.jpg";
import riftChessImg from "../assets/games/rift-chess.jpg";
import sakuraImg from "../assets/games/sakura.jpg";
import sonarMazeImg from "../assets/games/sonar-maze.jpg";
import tribalGodsImg from "../assets/games/tribal-gods.jpg";
import turboKartImg from "../assets/games/turbo-kart.jpg";
import voxelcraftImg from "../assets/games/voxelcraft.jpg";

export const GAME_AVATARS: string[] = [
  avatar0,
  avatar1,
  avatar2,
  avatar3,
  avatar4,
  avatar5,
  avatar6,
  avatar7,
];

export type GameCategory =
  | "全部"
  | "动作冒险"
  | "射击"
  | "竞速"
  | "平台跳跃"
  | "策略与塔防"
  | "经营与模拟"
  | "解谜与卡牌"
  | "体育竞技";

export const GAME_CATEGORIES: GameCategory[] = [
  "全部",
  "动作冒险",
  "射击",
  "竞速",
  "平台跳跃",
  "策略与塔防",
  "经营与模拟",
  "解谜与卡牌",
  "体育竞技",
];

export interface GameExample {
  id: string;
  title: string;
  category: Exclude<GameCategory, "全部">;
  coverImage: string;
  prompt: string;
}

export const GAME_EXAMPLES: GameExample[] = [
  {
    id: "voxelcraft",
    title: "又一个 VoxelCraft",
    category: "经营与模拟",
    coverImage: voxelcraftImg,
    prompt:
      "用 WebGL / Three.js 或 Canvas 做一个轻量体素沙盒建造游戏「VoxelCraft」：支持草地、木头、石块与水域切换，鼠标点击放置或挖掘方块，WASD 漫游山谷与瀑布场景，带昼夜光照切换。",
  },
  {
    id: "voxel-galleons",
    title: "体素盖伦帆船——海盗共和国",
    category: "动作冒险",
    coverImage: pirateGalleonImg,
    prompt:
      "做一个海盗帆船海上冒险与海战小游戏：操控黄金体素盖伦战舰在海浪中航行、规避礁石与炮火、发射侧舷礼炮击沉敌船并收集宝箱升级船体与炮台。",
  },
  {
    id: "turbo-kart",
    title: "涡轮卡丁车狂飙",
    category: "竞速",
    coverImage: turboKartImg,
    prompt:
      "做一个赛博朋克霓虹风格的 2.5D / 伪 3D 街机卡丁车竞速游戏「涡轮卡丁车狂飙」：支持方向键漂移过弯积攒氮气加速、拾取赛道道具、记录单圈最快成绩并显示实时车速表。",
  },
  {
    id: "tribal-gods",
    title: "部落神祇",
    category: "策略与塔防",
    coverImage: tribalGodsImg,
    prompt:
      "做一个奇幻群岛神明策略塔防游戏「部落神祇」：管理海岛部落人口与信仰值，建造神庙与瞭望塔，消耗法力施放雷电与风暴神迹抵御入侵舰队。",
  },
  {
    id: "sonar-maze",
    title: "声呐迷宫",
    category: "解谜与卡牌",
    coverImage: sonarMazeImg,
    prompt:
      "做一个极简科幻荧光青风格声呐探索解谜游戏「声呐迷宫」：黑暗迷宫中按空格发出声波脉冲照亮周围墙壁与机关，规划最短路径避开巡逻无人机并抵达出口。",
  },
  {
    id: "sakura",
    title: "樱花——永恒盛放之花的花瓣",
    category: "平台跳跃",
    coverImage: sakuraImg,
    prompt:
      "做一个唯美和风樱花动作平台跳跃游戏：操控剑士在飘落樱花与神社鸟居间二段跳、冲刺格挡并击败沿途武士幻影，带流畅残影特效与多关卡进度。",
  },
  {
    id: "rift-chess",
    title: "裂隙象棋",
    category: "解谜与卡牌",
    coverImage: riftChessImg,
    prompt:
      "做一个奇幻战术国际象棋变体游戏「裂隙象棋」：在 8x8 符文棋盘上加入随机传送裂隙格与每回合一次的元素技能卡，支持人机 AI 对战与走法高亮提示。",
  },
  {
    id: "pocket-soccer",
    title: "口袋足球",
    category: "体育竞技",
    coverImage: pocketSoccerImg,
    prompt:
      "做一个复古桌面弹射足球游戏「口袋足球」：红蓝双方各 3 枚磁力棋子轮流拖拽蓄力弹射，物理碰撞流畅，支持单人 AI 对战与双人同屏 3 球制胜，带进球慢动作粒子特效。",
  },
];

export function filterGameExamples(category: GameCategory): GameExample[] {
  if (category === "全部") return GAME_EXAMPLES;
  return GAME_EXAMPLES.filter((g) => g.category === category);
}
