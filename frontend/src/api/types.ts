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
  nr_throttled?: number;
  throttled_usec?: number;
}

export interface PoolMetrics {
  writer_total_conns: number;
  writer_acquired_conns: number;
  writer_idle_conns: number;
  reader_total_conns: number;
  reader_acquired_conns: number;
  reader_idle_conns: number;
  reader_healthy: boolean;
  reader_port?: number;
  reader_write_rejected: boolean;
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

export interface TimingConfig {
  loop_wait: number;
  retry_timeout: number;
  ttl: number;
  maximum_lag_on_failover: number;
  watchdog_mode: string;
  valid: boolean;
  validation_errors?: string[];
  safety_margin_sec: number;
  approx_detection_sec: number;
  source: string;
  is_dynamic: boolean;
}

export interface TimingProfile {
  name: string;
  description: string;
  loop_wait: number;
  retry_timeout: number;
  ttl: number;
  safety_margin_sec: number;
  approx_detection_sec: number;
  recommended: boolean;
}

export interface TimingRecommendation {
  sampled_at: string;
  probe_samples: number;
  dcs_p50_ms: number;
  dcs_p95_ms: number;
  dcs_p99_ms: number;
  dcs_jitter_ms: number;
  node_p50_ms: number;
  cpu_throttled_usec: number;
  recommended_name: string;
  rationale: string;
  profiles: TimingProfile[];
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
  pool?: PoolMetrics;
  timing?: TimingConfig;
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
  elapsed_ms?: number;
  phase: RunState;
  type: string;
  component?: string;
  node_id?: string;
  message: string;
  details?: Record<string, string>;
}

export interface OperationTrace {
  operation_id: string;
  client_id: string;
  sequence: number;
  phase: RunState;
  payload_hash: string;
  requested_value: string;
  invoked_at: string;
  completed_at: string;
  original_outcome: string;
  reconcile_query_at?: string;
  reconciled_outcome: string;
  duplicate_prevented: boolean;
  payload_mismatch_rejected: boolean;
  final_db_present: boolean;
  served_port?: number;
  latency_ms: number;
}

export interface TransactionSummary {
  attempted_writes: number;
  confirmed_writes: number;
  definitely_failed?: number;
  failed_client_writes: number;
  uncertain_outcomes: number;
  uncertain_committed: number;
  uncertain_rolled_back: number;
  duplicate_blocked_count: number;
  payload_mismatch_count?: number;
  reconciliation_failed?: number;
}

export interface SafetyInvariantResult {
  id: string;
  name: string;
  passed: boolean;
  evidence: string;
  sources: string[];
}

export interface ConsistencyCheckResult {
  model: string;
  checked_ops: number;
  valid: boolean;
  realtime_order_ok: boolean;
  sequential_legal: boolean;
  violations?: string[];
}

export interface RTOBreakdown {
  failure_detected_ms: number;
  election_ms: number;
  promotion_ms: number;
  haproxy_recovery_ms: number;
  first_sql_read_ms: number;
  first_sql_write_ms: number;
  pool_recovery_ms: number;
  rejoin_ms: number;
  total_rto_ms: number;
  availability_pct: number;
  measurement_window: string;
}

export interface RPOAnalysis {
  replication_mode: string;
  acknowledged_writes_lost: number;
  acknowledged_writes_recovered: number;
  uncertain_reconciled_committed: number;
  uncertain_reconciled_absent: number;
  estimated_rpo_ms: number;
  note: string;
}

export interface TestRun {
  schema_version?: string;
  checksum_sha256?: string;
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
  rto?: RTOBreakdown;
  rpo?: RPOAnalysis;
  timing_snapshot?: TimingConfig;
  pool_metrics?: PoolMetrics;
  invariants?: SafetyInvariantResult[];
  consistency?: ConsistencyCheckResult;
  operation_traces?: OperationTrace[];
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
