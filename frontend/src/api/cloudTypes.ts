export type TeamRole = 'owner' | 'admin' | 'operator' | 'viewer';

export interface CloudUser {
  id: string;
  github_id: string;
  github_login: string;
  display_name: string;
  avatar_url: string;
}

export interface TeamSummary {
  id: string;
  name: string;
  slug: string;
  role: TeamRole;
  created_at: string;
}

export interface AuthMeResponse {
  user: CloudUser;
  csrf_token: string;
  teams: TeamSummary[];
}

export interface CloudEnvironment {
  id: string;
  team_id: string;
  name: string;
  env_class: 'staging' | 'dev' | 'production';
  is_destructive_enabled: number | boolean;
  require_two_person_approval: number | boolean;
  pg_topology_type: string;
  capabilities_json: string;
  discovered_topology_json: string;
  last_discovered_at?: string | null;
  created_at: string;
}

export interface CloudAgent {
  id: string;
  team_id: string;
  environment_id: string;
  name: string;
  status: 'pending' | 'online' | 'degraded' | 'offline' | 'revoked';
  version: string;
  hostname: string;
  os_arch: string;
  capabilities_json: string;
  last_seen_at?: string | null;
  revoked_at?: string | null;
}

export interface ScenarioCapability {
  id: string;
  code: string;
  title: string;
  destructive: boolean;
  requiresApproval: boolean;
  description: string;
  supported: boolean;
  support_reason: string;
}

export interface CloudJob {
  id: string;
  team_id: string;
  environment_id: string;
  agent_id?: string | null;
  scenario_id: string;
  status: string;
  requested_by: string;
  approved_by?: string | null;
  error_message?: string;
  created_at: string;
  completed_at?: string | null;
}

export interface CloudReport {
  id: string;
  job_id: string;
  team_id: string;
  environment_id: string;
  scenario_id: string;
  outcome: string;
  checksum_sha256: string;
  size_bytes: number;
  rto_ms?: number | null;
  rto_status: string;
  availability_pct?: number | null;
  created_at: string;
}

export interface ReportComparison {
  baseline: CloudReport;
  candidate: CloudReport;
  delta: {
    rto_ms: number | null;
    availability_pct: number | null;
    regression_detected: boolean;
  };
}

export interface CloudJobEvent {
  seq: number;
  phase: string;
  event_type: string;
  component: string;
  node_id?: string;
  message: string;
  created_at: string;
}

export interface CloudJobDetail {
  job: CloudJob;
  events: CloudJobEvent[];
  report: CloudReport | null;
}

export interface CloudUsageResponse {
  caps: { d1ArtifactsMaxBytes: number; d1DailyWritesCap: number };
  team_d1_artifact_bytes: number;
  team_report_count: number;
  artifact_store: string;
  daily_counters?: Array<{ period_day: string; worker_requests: number; d1_writes: number }>;
}
