export type ClusterState =
  | 'initializing'
  | 'ready'
  | 'running'
  | 'recovering'
  | 'degraded'
  | 'blocked';

export type RunState =
  | 'accepted'
  | 'preflight'
  | 'baseline'
  | 'fault_injection'
  | 'election'
  | 'promotion'
  | 'routing_verification'
  | 'recovery_verification'
  | 'rejoin'
  | 'cleanup'
  | 'completed'
  | 'failed'
  | 'cancelled';

export interface MemoryMetrics {
  limit_bytes: number;
  current_bytes: number;
  peak_bytes: number;
  headroom_bytes: number;
  headroom_mb: number;
  usage_percent: number;
  source: string;
}

export interface CPUMetrics {
  quota_raw: string;
  cores_limit: number;
  usage_usec: number;
}

export interface ComponentHealth {
  name: string;
  status: 'healthy' | 'degraded' | 'down' | 'unknown';
  role?: string;
  detail?: string;
  port?: number;
  timeline?: number;
}

export interface ReplicationInfo {
  healthy: boolean;
  state: string;
  sync_state: string;
  application_name: string;
  sent_lsn: string;
  write_lsn: string;
  flush_lsn: string;
  replay_lsn: string;
  lag_bytes: number;
  sampled_at: string;
}

export interface ClusterTopology {
  boot_id: string;
  sampled_at: string;
  etcd: ComponentHealth;
  patroni_a: ComponentHealth;
  patroni_b: ComponentHealth;
  postgres_a: ComponentHealth;
  postgres_b: ComponentHealth;
  haproxy: ComponentHealth;
  toxiproxy: ComponentHealth;
  replication: ReplicationInfo;
}

export interface SystemStatus {
  state: ClusterState;
  ready: boolean;
  boot_id: string;
  started_at: string;
  uptime_sec: number;
  reason?: string;
  active_run_id?: string;
  cooldown_remaining_sec: number;
  memory: MemoryMetrics;
  cpu: CPUMetrics;
  topology: ClusterTopology;
  limitations: string[];
}

export interface OptionLimits {
  min_concurrency: number;
  max_concurrency: number;
  min_duration_sec: number;
  max_duration_sec: number;
  min_latency_ms: number;
  max_latency_ms: number;
}

export interface ScenarioOptions {
  concurrency: number;
  duration_sec: number;
  latency_ms?: number;
}

export interface Scenario {
  id: string;
  code: string;
  title: string;
  description: string;
  what_will_fail: string;
  impact: string;
  expected_observations: string[];
  max_duration_sec: number;
  destructive: boolean;
  supports_latency: boolean;
  default_options: ScenarioOptions;
  limits: OptionLimits;
}

export interface RunEvent {
  run_id: string;
  sequence: number;
  timestamp: string;
  phase: RunState;
  type: string;
  message: string;
  details?: Record<string, string>;
}

export interface TransactionSummary {
  attempted_writes: number;
  confirmed_writes: number;
  failed_client_writes: number;
  uncertain_outcomes: number;
  uncertain_committed: number;
  uncertain_rolled_back: number;
  duplicate_blocked_count: number;
}

export interface TestRun {
  id: string;
  boot_id: string;
  scenario_id: string;
  scenario_code: string;
  scenario_title: string;
  state: RunState;
  started_at: string;
  ended_at?: string;
  duration_ms: number;
  options: ScenarioOptions;
  original_leader?: string;
  promoted_leader?: string;
  replica_node?: string;
  recovery_duration_ms: number;
  election_duration_ms: number;
  total_requests: number;
  failed_requests: number;
  p50_latency_ms: number;
  p95_latency_ms: number;
  p99_latency_ms: number;
  haproxy_routed_port?: number;
  sql_verified: boolean;
  cleanup_status: string;
  error?: string;
  transactions: TransactionSummary;
  events: RunEvent[];
  topology_before?: ClusterTopology;
  topology_after?: ClusterTopology;
}

export interface MetricsSummary {
  boot_id: string;
  total_runs: number;
  completed_runs: number;
  failed_runs: number;
  cancelled_runs: number;
  success_rate_pct: number | null;
  latest_recovery_ms: number | null;
  avg_recovery_ms: number | null;
  request_error_rate_pct: number | null;
  recent_runs: TestRun[];
}
