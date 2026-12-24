import type { Project } from "./types";

export type ProjectFilter = "all" | "favorites";

export type ScheduleCadence = "daily" | "weekly" | "monthly" | "once";

export interface ScheduledTask {
  id: string;
  name: string;
  prompt: string;
  cadence: ScheduleCadence;
  time: string;
  projectId: string | null;
  projectName: string | null;
  enabled: boolean;
  createdAt: string;
}

const SCHEDULES_KEY = "atoms.scheduledTasks.v1";

/** 格式化项目日期为 YYYY/MM/DD（对齐 Atoms 项目卡片展示样式） */
export function formatProjectDate(iso: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) {
    const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})/);
    return m ? `${m[1]}/${m[2]}/${m[3]}` : iso.slice(0, 10);
  }
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}/${m}/${day}`;
}

/** 按全部 / 已收藏筛选历史项目（以数据库返回的 favorited 字段为准） */
export function filterProjects(
  projects: readonly Project[],
  filter: ProjectFilter,
): Project[] {
  if (filter === "favorites") {
    return projects.filter((p) => Boolean(p.favorited));
  }
  return [...projects];
}

const CADENCE_LABELS: Record<ScheduleCadence, string> = {
  daily: "每天",
  weekly: "每周",
  monthly: "每月",
  once: "单次",
};

export function formatScheduleLabel(cadence: ScheduleCadence, time: string): string {
  const label = CADENCE_LABELS[cadence] ?? "每天";
  const cleanTime = time.trim() || "09:00";
  return `${label} · ${cleanTime}`;
}

export function createScheduledTask(input: {
  name: string;
  prompt: string;
  cadence: ScheduleCadence;
  time: string;
  projectId?: string | null;
  projectName?: string | null;
  now?: Date;
}): ScheduledTask {
  const now = input.now ?? new Date();
  const id = `sched_${now.getTime().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  return {
    id,
    name: input.name.trim(),
    prompt: input.prompt.trim(),
    cadence: input.cadence,
    time: input.time.trim() || "09:00",
    projectId: input.projectId ?? null,
    projectName: input.projectName ?? null,
    enabled: true,
    createdAt: now.toISOString(),
  };
}

export function loadScheduledTasks(storage?: Pick<Storage, "getItem"> | null): ScheduledTask[] {
  try {
    const store = storage ?? (typeof localStorage !== "undefined" ? localStorage : null);
    if (!store) return [];
    const raw = store.getItem(SCHEDULES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is ScheduledTask =>
        Boolean(item) &&
        typeof item === "object" &&
        typeof item.id === "string" &&
        typeof item.name === "string" &&
        typeof item.prompt === "string",
    );
  } catch {
    return [];
  }
}

export function saveScheduledTasks(
  tasks: readonly ScheduledTask[],
  storage?: Pick<Storage, "setItem"> | null,
): void {
  try {
    const store = storage ?? (typeof localStorage !== "undefined" ? localStorage : null);
    if (!store) return;
    store.setItem(SCHEDULES_KEY, JSON.stringify(tasks));
  } catch {
    // 忽略存储受限错误
  }
}
