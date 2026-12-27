export type TeamRole = 'owner' | 'admin' | 'operator' | 'viewer';

export type JobStatus =
  | 'pending_approval'
  | 'queued'
  | 'leased'
  | 'running'
  | 'passed'
  | 'failed'
  | 'blocked'
  | 'not_supported'
  | 'cancelled'
  | 'timed_out';

export interface Env {
  DB: D1Database;
  REPORTS_BUCKET?: R2Bucket;
  ENVIRONMENT: string;
  ALLOWED_ORIGINS: string;
  FREE_TIER_R2_MAX_BYTES: string;
  FREE_TIER_D1_DAILY_WRITES_CAP: string;
  GITHUB_CLIENT_ID?: string;
  GITHUB_CLIENT_SECRET?: string;
  GITHUB_CALLBACK_URL?: string;
  SESSION_SECRET?: string;
  BOOTSTRAP_OWNER_GITHUB_LOGIN?: string;
  FRONTEND_URL?: string;
}

export interface UserRow {
  id: string;
  github_id: string;
  github_login: string;
  display_name: string;
  avatar_url: string;
  email: string;
  created_at: string;
}

export interface SessionContext {
  user: UserRow;
  sessionId: string;
  csrfToken: string;
}

export interface AgentCapabilities {
  postgres_connected: boolean;
  pg_version?: string;
  has_replica: boolean;
  has_patroni: boolean;
  has_etcd: boolean;
  has_haproxy: boolean;
  has_toxiproxy: boolean;
  has_failover_adapter: boolean;
  has_dcs_isolation_adapter: boolean;
  notes?: string[];
}

export interface ScenarioSpec {
  id: string;
  code: string;
  title: string;
  destructive: boolean;
  requiresApproval: boolean;
  requiredCapabilities: (keyof AgentCapabilities)[];
  description: string;
}

export class HttpError extends Error {
  status: number;
  code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function jsonResponse(data: unknown, status = 200, headers: HeadersInit = {}): Response {
  const h = new Headers(headers);
  h.set('Content-Type', 'application/json; charset=utf-8');
  return new Response(JSON.stringify(data), { status, headers: h });
}
