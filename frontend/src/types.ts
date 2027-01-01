export type Mode = "engineer" | "team" | "slides";

export interface Workspace {
  id: string;
  name: string;
  is_default: boolean;
  project_count: number;
  created_at: string;
  updated_at: string;
}

export interface EnvGatewayConfig {
  base_url: string;
  api_key_configured: boolean;
  default_model: string;
}

export interface Project {
  id: string;
  workspace_id?: string;
  name: string;
  mode: Mode;
  model: string | null;
  favorited?: boolean;
  auto_title?: boolean;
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
  kind?: "runtime" | "resource" | "blank-screen";
}

export interface PreviewErrorContext {
  errors: PreviewError[];
}

export interface VersionDetail {
  seq: number;
  summary: string | null;
  source: string;
  created_at: string;
  files: string[];
}

export interface ChatUpdatePayload {
  mode?: "engineer" | "team";
  model?: string;
}

export type SandboxDriverName = "docker" | "subprocess";
export type SandboxLifecycleStatus = "stopped" | "starting" | "running" | "stopping" | "error";
export type PreviewModePreference = "auto" | "static" | "sandbox";

export interface SandboxQuickCommand {
  label: string;
  command: string;
}

export interface SandboxStatus {
  project_id: string;
  driver: SandboxDriverName;
  available_driver: SandboxDriverName;
  docker_available: boolean;
  status: SandboxLifecycleStatus;
  container_id: string | null;
  pid: number | null;
  runtime_kind: "static" | "node" | "python" | "custom";
  start_command: string | null;
  preview_port: number | null;
  preview_ready: boolean;
  preview_url: string | null;
  started_at: string | null;
  last_active_at: string | null;
  idle_timeout_sec: number;
  idle_remaining_sec: number | null;
  error_message: string | null;
  quick_commands: SandboxQuickCommand[];
}

export interface SandboxLogEntry {
  seq: number;
  timestamp: string;
  stream: "stdout" | "stderr" | "system";
  source: "lifecycle" | "preview" | "exec" | "agent";
  text: string;
}

export interface SandboxExecResult {
  exec_id: string;
  command: string;
  exit_code: number;
  stdout: string;
  stderr: string;
  duration_ms: number;
  timed_out: boolean;
  truncated: boolean;
}


