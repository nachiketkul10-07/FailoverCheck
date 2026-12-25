import type {
  ClusterTopology,
  MetricsSummary,
  Scenario,
  ScenarioOptions,
  SystemStatus,
  TestRun,
  TimingConfig,
  TimingRecommendation,
} from './types';

export const API_BASE_URL = (
  import.meta.env.VITE_API_BASE_URL || 'http://localhost:8080'
).replace(/\/+$/, '');

export class ApiError extends Error {
  status: number;
  code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function request<T>(path: string, init?: RequestInit, timeoutMs = 9000): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${API_BASE_URL}${path}`, {
      ...init,
      signal: controller.signal,
      headers: {
        Accept: 'application/json',
        ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
        ...init?.headers,
      },
    });
    const text = await res.text();
    let parsed: unknown = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = null;
    }
    if (!res.ok) {
      const errObj = parsed as { code?: string; message?: string } | null;
      throw new ApiError(
        res.status,
        errObj?.code || 'http_error',
        errObj?.message || `Backend returned HTTP ${res.status}`
      );
    }
    return parsed as T;
  } catch (err) {
    if (err instanceof ApiError) throw err;
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new ApiError(0, 'timeout', 'Backend request timed out (Render Free may be waking up)');
    }
    throw new ApiError(0, 'network_error', 'Unable to reach backend API');
  } finally {
    clearTimeout(timer);
  }
}

export const apiClient = {
  getStatus: () => request<SystemStatus>('/api/v1/status'),
  getScenarios: () =>
    request<{ available: boolean; scenarios: Scenario[] }>('/api/v1/scenarios'),
  getMetrics: () => request<MetricsSummary>('/api/v1/metrics'),
  getTopology: () => request<ClusterTopology>('/api/v1/cluster/topology'),
  getTiming: () => request<TimingConfig>('/api/v1/timing'),
  recommendTiming: () =>
    request<TimingRecommendation>('/api/v1/timing/recommend', { method: 'POST' }),
  listRuns: () => request<{ boot_id: string; runs: TestRun[] }>('/api/v1/runs'),
  getRun: (runId: string) => request<TestRun>(`/api/v1/runs/${encodeURIComponent(runId)}`),
  startRun: (scenario_id: string, options: ScenarioOptions) =>
    request<TestRun>('/api/v1/runs', {
      method: 'POST',
      body: JSON.stringify({ scenario_id, options }),
    }),
  cancelRun: (runId: string) =>
    request<{ status: string; message: string }>(
      `/api/v1/runs/${encodeURIComponent(runId)}/cancel`,
      { method: 'POST' }
    ),
  recoverCluster: () =>
    request<{ status: string; message: string }>('/api/v1/system/recover', {
      method: 'POST',
    }),
  reportUrl: (runId: string, format: 'json' | 'html' | 'junit') =>
    `${API_BASE_URL}/api/v1/runs/${encodeURIComponent(runId)}/report?format=${format}`,
};
