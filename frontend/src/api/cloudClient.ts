import type {
  AuthMeResponse,
  CloudAgent,
  CloudEnvironment,
  CloudJob,
  CloudJobDetail,
  CloudReport,
  CloudUsageResponse,
  ReportComparison,
  ScenarioCapability,
  TeamRole,
} from './cloudTypes';

// Default to same-origin ('') so browser requests route through the Cloudflare Pages
// Functions proxy (/api/*) without third-party cookies between pages.dev and workers.dev.
export const CLOUD_API_URL = (import.meta.env.VITE_CLOUD_API_URL || '').replace(/\/+$/, '');

let csrfToken = '';

export function setCloudCsrfToken(tok: string) {
  csrfToken = tok;
}

async function ensureCsrfToken() {
  if (!csrfToken) {
    try {
      const res = await fetch(`${CLOUD_API_URL}/api/v1/auth/me`, {
        credentials: 'include',
        headers: { Accept: 'application/json' },
      });
      if (res.ok) {
        const data = (await res.json()) as AuthMeResponse;
        if (data.csrf_token) {
          csrfToken = data.csrf_token;
        }
      }
    } catch {
      // ignore; server will return 401/403 if unauthenticated
    }
  }
}

async function cloudReq<T>(path: string, init?: RequestInit): Promise<T> {
  const method = (init?.method || 'GET').toUpperCase();
  if (method !== 'GET' && method !== 'HEAD') {
    await ensureCsrfToken();
  }
  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
    ...(csrfToken ? { 'X-CSRF-Token': csrfToken } : {}),
  };
  const res = await fetch(`${CLOUD_API_URL}${path}`, {
    ...init,
    credentials: 'include',
    headers: { ...headers, ...(init?.headers as Record<string, string> | undefined) },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error((data as { message?: string }).message || `HTTP ${res.status}`);
  }
  return data as T;
}

export const cloudClient = {
  githubLoginUrl: (redirectTo = '/team') =>
    `${CLOUD_API_URL}/api/v1/auth/github/login?redirect_to=${encodeURIComponent(redirectTo)}`,
  getMe: async () => {
    const me = await cloudReq<AuthMeResponse>('/api/v1/auth/me');
    setCloudCsrfToken(me.csrf_token);
    return me;
  },
  logout: () => cloudReq<{ status: string }>('/api/v1/auth/logout', { method: 'POST' }),
  createTeam: (name: string) =>
    cloudReq<{ id: string; name: string; slug: string }>('/api/v1/teams', {
      method: 'POST',
      body: JSON.stringify({ name }),
    }),
  acceptInvitation: (token: string) =>
    cloudReq<{ team_id: string; role: TeamRole }>('/api/v1/invitations/accept', {
      method: 'POST',
      body: JSON.stringify({ token }),
    }),
  listMembers: (teamId: string) =>
    cloudReq<{ members: Array<{ id: string; github_login: string; display_name: string; role: TeamRole }> }>(
      `/api/v1/teams/${teamId}/members`
    ),
  createInvitation: (teamId: string, role: 'admin' | 'operator' | 'viewer') =>
    cloudReq<{ id: string; token: string; role: string; expires_at: string }>(
      `/api/v1/teams/${teamId}/invitations`,
      { method: 'POST', body: JSON.stringify({ role, expires_hours: 48 }) }
    ),
  listAudit: (teamId: string) =>
    cloudReq<{ events: Array<{ id: number; action: string; target_type: string; target_id: string; created_at: string }> }>(
      `/api/v1/teams/${teamId}/audit`
    ),
  getUsage: (teamId: string) =>
    cloudReq<CloudUsageResponse>(`/api/v1/teams/${teamId}/usage`),
  listEnvironments: (teamId: string) =>
    cloudReq<{ environments: CloudEnvironment[] }>(`/api/v1/teams/${teamId}/environments`),
  createEnvironment: (
    teamId: string,
    payload: { name: string; env_class: 'staging' | 'dev' | 'production'; is_destructive_enabled: boolean }
  ) =>
    cloudReq<CloudEnvironment>(`/api/v1/teams/${teamId}/environments`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateEnvironment: (
    teamId: string,
    envId: string,
    payload: { is_destructive_enabled: boolean; require_two_person_approval: boolean }
  ) =>
    cloudReq<{ id: string; is_destructive_enabled: boolean; require_two_person_approval: boolean }>(
      `/api/v1/teams/${teamId}/environments/${envId}`,
      { method: 'PATCH', body: JSON.stringify(payload) }
    ),
  getEnvScenarios: (teamId: string, envId: string) =>
    cloudReq<{ environment_id: string; scenarios: ScenarioCapability[] }>(
      `/api/v1/teams/${teamId}/environments/${envId}/scenarios`
    ),
  listAgents: (teamId: string) =>
    cloudReq<{ agents: CloudAgent[] }>(`/api/v1/teams/${teamId}/agents`),
  createAgentEnrollment: (teamId: string, environment_id: string, name: string) =>
    cloudReq<{ id: string; enrollment_code: string; enrollment_expires_at: string }>(
      `/api/v1/teams/${teamId}/agents`,
      { method: 'POST', body: JSON.stringify({ environment_id, name }) }
    ),
  revokeAgent: (teamId: string, agentId: string) =>
    cloudReq<{ id: string; status: string }>(`/api/v1/teams/${teamId}/agents/${agentId}/revoke`, {
      method: 'POST',
    }),
  listJobs: (teamId: string) =>
    cloudReq<{ jobs: CloudJob[] }>(`/api/v1/teams/${teamId}/jobs`),
  getJob: (teamId: string, jobId: string) =>
    cloudReq<CloudJobDetail>(`/api/v1/teams/${teamId}/jobs/${jobId}`),
  createJob: (teamId: string, environment_id: string, scenario_id: string) =>
    cloudReq<CloudJob>(`/api/v1/teams/${teamId}/jobs`, {
      method: 'POST',
      body: JSON.stringify({ environment_id, scenario_id }),
    }),
  approveJob: (teamId: string, jobId: string) =>
    cloudReq<CloudJob>(`/api/v1/teams/${teamId}/jobs/${jobId}/approve`, { method: 'POST' }),
  cancelJob: (teamId: string, jobId: string) =>
    cloudReq<CloudJob>(`/api/v1/teams/${teamId}/jobs/${jobId}/cancel`, { method: 'POST' }),
  listReports: (teamId: string) =>
    cloudReq<{ reports: CloudReport[] }>(`/api/v1/teams/${teamId}/reports`),
  reportDownloadUrl: (teamId: string, reportId: string, format: 'json' | 'html' | 'junit') =>
    `${CLOUD_API_URL}/api/v1/teams/${teamId}/reports/${reportId}?format=${format}`,
  getReportJson: (teamId: string, reportId: string) =>
    cloudReq<Record<string, unknown>>(`/api/v1/teams/${teamId}/reports/${reportId}?format=json`),
  deleteReport: (teamId: string, reportId: string) =>
    cloudReq<{ status: string; id: string }>(`/api/v1/teams/${teamId}/reports/${reportId}`, {
      method: 'DELETE',
    }),
  compareReports: (teamId: string, a: string, b: string) =>
    cloudReq<ReportComparison>(
      `/api/v1/teams/${teamId}/reports/compare?a=${encodeURIComponent(a)}&b=${encodeURIComponent(b)}`
    ),
};
