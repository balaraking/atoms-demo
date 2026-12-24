import { describe, expect, it } from "vitest";

import {
  createScheduledTask,
  filterProjects,
  formatProjectDate,
  formatScheduleLabel,
  loadScheduledTasks,
  saveScheduledTasks,
} from "./projectsMeta";
import type { Project } from "./types";

function makeMemoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
  };
}

const sampleProjects: Project[] = [
  {
    id: "p1",
    name: "Atoms的Agent员工及职责",
    mode: "team",
    model: null,
    favorited: false,
    created_at: "2026-12-24T08:00:00Z",
    updated_at: "2026-12-24T09:00:00Z",
  },
  {
    id: "p2",
    name: "阿勒泰7天游行程规划演示",
    mode: "slides",
    model: null,
    favorited: true,
    created_at: "2026-12-23T08:00:00Z",
    updated_at: "2026-12-24T09:10:00Z",
  },
];

describe("projectsMeta", () => {
  it("formats ISO dates as YYYY/MM/DD", () => {
    expect(formatProjectDate("2026-12-24T12:00:00Z")).toBe("2026/12/24");
    expect(formatProjectDate("2026-01-05")).toBe("2026/01/05");
    expect(formatProjectDate("")).toBe("");
  });

  it("filters projects by all and database-backed favorited flag", () => {
    expect(filterProjects(sampleProjects, "all").map((p) => p.id)).toEqual(["p1", "p2"]);
    expect(filterProjects(sampleProjects, "favorites").map((p) => p.id)).toEqual(["p2"]);
  });

  it("creates, formats, and persists scheduled tasks", () => {
    const store = makeMemoryStorage();
    const task = createScheduledTask({
      name: "每日竞品监测",
      prompt: "@iris 汇总竞品昨日更新",
      cadence: "daily",
      time: "09:30",
      projectId: "p1",
      projectName: "Atoms的Agent员工及职责",
      now: new Date("2026-12-24T08:00:00Z"),
    });

    expect(task.enabled).toBe(true);
    expect(formatScheduleLabel(task.cadence, task.time)).toBe("每天 · 09:30");

    saveScheduledTasks([task], store);
    const loaded = loadScheduledTasks(store);
    expect(loaded).toHaveLength(1);
    expect(loaded[0].name).toBe("每日竞品监测");
    expect(loaded[0].projectId).toBe("p1");
  });
});
