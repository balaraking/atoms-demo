import type { Project } from "./types";

/** 按项目模式决定打开地址：幻灯片项目进幻灯片工作台，其余进普通工作台。 */
export function projectPath(p: Pick<Project, "id" | "mode">): string {
  return p.mode === "slides" ? `/s/${p.id}` : `/w/${p.id}`;
}
