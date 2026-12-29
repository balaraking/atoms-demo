import avatar0 from "../assets/games/avatars/avatar-0.png";
import avatar1 from "../assets/games/avatars/avatar-1.png";
import avatar2 from "../assets/games/avatars/avatar-2.png";
import avatar3 from "../assets/games/avatars/avatar-3.png";
import avatar4 from "../assets/games/avatars/avatar-4.png";
import avatar5 from "../assets/games/avatars/avatar-5.png";
import avatar6 from "../assets/games/avatars/avatar-6.png";
import avatar7 from "../assets/games/avatars/avatar-7.png";

export interface AgentProfile {
  id: string;
  name: string;
  role: string;
  summary: string;
  avatar: string;
  avatarBg: string;
  ring: string;
}

/**
 * Atoms 官方 8 位 Agent 角色清单（与后端 backend/app/agent/personas.py 保持一致）。
 */
export const AGENTS: readonly AgentProfile[] = [
  {
    id: "mike",
    name: "Mike",
    role: "团队负责人",
    summary: "拆解需求、制订计划、分配任务，协调多位成员一起完成项目。",
    avatar: avatar0,
    avatarBg: "bg-[#FFEDD5] text-[#C2410C]",
    ring: "ring-[#FED7AA]",
  },
  {
    id: "emma",
    name: "Emma",
    role: "产品经理",
    summary: "明确产品给谁用、用户怎么操作、哪些功能优先做，撰写 PRD。",
    avatar: avatar3,
    avatarBg: "bg-[#FCE7F3] text-[#BE185D]",
    ring: "ring-[#FBCFE8]",
  },
  {
    id: "bob",
    name: "Bob",
    role: "架构师",
    summary: "设计系统结构和数据模型，评估外部服务接入与技术限制。",
    avatar: avatar4,
    avatarBg: "bg-[#E2E8F0] text-[#334155]",
    ring: "ring-[#CBD5E1]",
  },
  {
    id: "alex",
    name: "Alex",
    role: "工程师",
    summary: "开发网站、应用和游戏，修改功能、修复问题并测试。",
    avatar: avatar5,
    avatarBg: "bg-[#DBEAFE] text-[#1D4ED8]",
    ring: "ring-[#BFDBFE]",
  },
  {
    id: "david",
    name: "David",
    role: "数据分析师",
    summary: "分析文件和数据，解读关键指标和变化趋势。",
    avatar: avatar6,
    avatarBg: "bg-[#DCFCE7] text-[#15803D]",
    ring: "ring-[#BBF7D0]",
  },
  {
    id: "sarah",
    name: "Sarah",
    role: "SEO 专家",
    summary: "分析网站在搜索中的表现，找出值得优先优化的页面和内容。",
    avatar: avatar2,
    avatarBg: "bg-[#FEF3C7] text-[#B45309]",
    ring: "ring-[#FDE68A]",
  },
  {
    id: "adrian",
    name: "Adrian",
    role: "广告专家",
    summary: "为已发布的网站准备 Google Ads 广告，分析投放效果。",
    avatar: avatar1,
    avatarBg: "bg-[#FEF9C3] text-[#A16207]",
    ring: "ring-[#FEF08A]",
  },
  {
    id: "iris",
    name: "Iris",
    role: "深度研究员",
    summary: "深入调研市场、竞品、目标受众或技术问题。",
    avatar: avatar7,
    avatarBg: "bg-[#EDE9FE] text-[#6D28D9]",
    ring: "ring-[#DDD6FE]",
  },
];

const AGENT_MAP = new Map<string, AgentProfile>(AGENTS.map((a) => [a.id, a]));

export function getAgentProfile(agentId: string | undefined): AgentProfile {
  const key = (agentId || "").trim().toLowerCase();
  return AGENT_MAP.get(key) || AGENT_MAP.get("alex")!;
}

export function getAgentDisplayName(agentId: string | undefined): string | null {
  const key = (agentId || "").trim().toLowerCase();
  return AGENT_MAP.get(key)?.name ?? null;
}
