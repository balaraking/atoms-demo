export type Mode = "engineer" | "team" | "slides";

export interface Project {
  id: string;
  name: string;
  mode: Mode;
  model: string | null;
  favorited?: boolean;
  has_preview?: boolean;
  created_at: string;
  updated_at: string;
}

export interface VersionRow {
  seq: number;
  summary: string | null;
  source: string;
  files: string[];
  created_at: string;
  current: boolean;
}

export interface MessageRow {
  id: number;
  role: string;
  content: string;
  events_json: string | null;
  cost_usd: number | null;
  duration_ms: number | null;
  usage_json: string | null;
  model: string | null;
  created_at: string;
}

export interface RunStatus {
  active: boolean;
  turn_id: string | null;
}

export interface ProjectDetail {
  project: Project;
  messages: MessageRow[];
  versions: VersionRow[];
  files: string[];
  run: RunStatus;
}

export type AguiFrame = Record<string, any>;

export interface GatewayStatus {
  configured: boolean;
  reachable: boolean;
  detail: string;
}

export interface PreviewError {
  message: string;
  file: string;
  line: number;
  col?: number;
}
