export interface AgentProfile {
  id: string;
  name: string;
  role: string;
  summary: string;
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
    avatarBg: "bg-[#EDE9FE] text-[#6D28D9]",
    ring: "ring-[#DDD6FE]",
  },
  {
    id: "emma",
    name: "Emma",
    role: "产品经理",
    summary: "明确产品给谁用、用户怎么操作、哪些功能优先做，撰写 PRD。",
    avatarBg: "bg-[#FEF3C7] text-[#B45309]",
    ring: "ring-[#FDE68A]",
  },
  {
    id: "bob",
    name: "Bob",
    role: "架构师",
    summary: "设计系统结构和数据模型，评估外部服务接入与技术限制。",
    avatarBg: "bg-[#DCFCE7] text-[#15803D]",
    ring: "ring-[#BBF7D0]",
  },
  {
    id: "alex",
    name: "Alex",
    role: "工程师",
    summary: "开发网站、应用和游戏，修改功能、修复问题并测试。",
    avatarBg: "bg-[#DBEAFE] text-[#1D4ED8]",
    ring: "ring-[#BFDBFE]",
  },
  {
    id: "david",
    name: "David",
    role: "数据分析师",
    summary: "分析文件和数据，解读关键指标和变化趋势。",
    avatarBg: "bg-[#CFFAFE] text-[#0E7490]",
    ring: "ring-[#A5F3FC]",
  },
  {
    id: "sarah",
    name: "Sarah",
    role: "SEO 专家",
    summary: "分析网站在搜索中的表现，找出值得优先优化的页面和内容。",
    avatarBg: "bg-[#FFE4E6] text-[#BE123C]",
    ring: "ring-[#FECDD3]",
  },
  {
    id: "adrian",
    name: "Adrian",
    role: "广告专家",
    summary: "为已发布的网站准备 Google Ads 广告，分析投放效果。",
    avatarBg: "bg-[#FFEDD5] text-[#C2410C]",
    ring: "ring-[#FED7AA]",
  },
  {
    id: "iris",
    name: "Iris",
    role: "深度研究员",
    summary: "深入调研市场、竞品、目标受众或技术问题。",
    avatarBg: "bg-[#E0E7FF] text-[#4338CA]",
    ring: "ring-[#C7D2FE]",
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
