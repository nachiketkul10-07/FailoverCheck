package models

import "time"

type ClusterState string

const (
	ClusterInitializing ClusterState = "initializing"
	ClusterReady        ClusterState = "ready"
	ClusterRunning      ClusterState = "running"
	ClusterRecovering   ClusterState = "recovering"
	ClusterDegraded     ClusterState = "degraded"
	ClusterBlocked      ClusterState = "blocked"
)

type RunState string

const (
	RunAccepted             RunState = "accepted"
	RunPreflight            RunState = "preflight"
	RunBaseline             RunState = "baseline"
	RunFaultInjection       RunState = "fault_injection"
	RunElection             RunState = "election"
	RunPromotion            RunState = "promotion"
	RunRoutingVerification  RunState = "routing_verification"
	RunRecoveryVerification RunState = "recovery_verification"
	RunRejoin               RunState = "rejoin"
	RunCleanup              RunState = "cleanup"
	RunCompleted            RunState = "completed"
	RunFailed               RunState = "failed"
	RunCancelled            RunState = "cancelled"
)

type MemoryMetrics struct {
	LimitBytes    uint64  `json:"limit_bytes"`
	CurrentBytes  uint64  `json:"current_bytes"`
	PeakBytes     uint64  `json:"peak_bytes"`
	PeakStatus    string  `json:"peak_status,omitempty"`
	HeadroomBytes uint64  `json:"headroom_bytes"`
	HeadroomMB    float64 `json:"headroom_mb"`
	UsagePercent  float64 `json:"usage_percent"`
	Source        string  `json:"source"`
}

type CPUMetrics struct {
	QuotaRaw      string  `json:"quota_raw"`
	CoresLimit    float64 `json:"cores_limit"`
	UsageUsec     uint64  `json:"usage_usec"`
	NrThrottled   uint64  `json:"nr_throttled"`
	ThrottledUsec uint64  `json:"throttled_usec"`
}

type PoolMetrics struct {
	WriterTotalConns    int32 `json:"writer_total_conns"`
	WriterAcquiredConns int32 `json:"writer_acquired_conns"`
	WriterIdleConns     int32 `json:"writer_idle_conns"`
	ReaderTotalConns    int32 `json:"reader_total_conns"`
	ReaderAcquiredConns int32 `json:"reader_acquired_conns"`
	ReaderIdleConns     int32 `json:"reader_idle_conns"`
	ReaderHealthy       bool  `json:"reader_healthy"`
	ReaderPort          int   `json:"reader_port,omitempty"`
	ReaderWriteRejected bool  `json:"reader_write_rejected"`
}

type ComponentHealth struct {
	Name     string `json:"name"`
	Status   string `json:"status"` // healthy, degraded, down, unknown
	Role     string `json:"role,omitempty"`
	Detail   string `json:"detail,omitempty"`
	Port     int    `json:"port,omitempty"`
	Timeline int    `json:"timeline,omitempty"`
}

type ReplicationInfo struct {
	Healthy         bool   `json:"healthy"`
	State           string `json:"state"`
	SyncState       string `json:"sync_state"`
	ApplicationName string `json:"application_name"`
	SentLSN         string `json:"sent_lsn"`
	WriteLSN        string `json:"write_lsn"`
	FlushLSN        string `json:"flush_lsn"`
	ReplayLSN       string `json:"replay_lsn"`
	LagBytes        int64  `json:"lag_bytes"`
	SampledAt       string `json:"sampled_at"`
}

type ClusterTopology struct {
	BootID      string          `json:"boot_id"`
	SampledAt   string          `json:"sampled_at"`
	Etcd        ComponentHealth `json:"etcd"`
	PatroniA    ComponentHealth `json:"patroni_a"`
	PatroniB    ComponentHealth `json:"patroni_b"`
	PostgresA   ComponentHealth `json:"postgres_a"`
	PostgresB   ComponentHealth `json:"postgres_b"`
	HAProxy     ComponentHealth `json:"haproxy"`
	Toxiproxy   ComponentHealth `json:"toxiproxy"`
	Replication ReplicationInfo `json:"replication"`
}

type TimingConfig struct {
	LoopWait             int      `json:"loop_wait"`
	RetryTimeout         int      `json:"retry_timeout"`
	TTL                  int      `json:"ttl"`
	MaximumLagOnFailover int64    `json:"maximum_lag_on_failover"`
	WatchdogMode         string   `json:"watchdog_mode"`
	Valid                bool     `json:"valid"`
	ValidationErrors     []string `json:"validation_errors,omitempty"`
	SafetyMarginSec      int      `json:"safety_margin_sec"`
	ApproxDetectionSec   int      `json:"approx_detection_sec"`
	Source               string   `json:"source"`
	IsDynamic            bool     `json:"is_dynamic"`
}

type TimingProfile struct {
	Name               string `json:"name"`
	Description        string `json:"description"`
	LoopWait           int    `json:"loop_wait"`
	RetryTimeout       int    `json:"retry_timeout"`
	TTL                int    `json:"ttl"`
	SafetyMarginSec    int    `json:"safety_margin_sec"`
	ApproxDetectionSec int    `json:"approx_detection_sec"`
	Recommended        bool   `json:"recommended"`
}

type TimingRecommendation struct {
	SampledAt        string          `json:"sampled_at"`
	ProbeSamples     int             `json:"probe_samples"`
	DCSP50Ms         float64         `json:"dcs_p50_ms"`
	DCSP95Ms         float64         `json:"dcs_p95_ms"`
	DCSP99Ms         float64         `json:"dcs_p99_ms"`
	DCSJitterMs      float64         `json:"dcs_jitter_ms"`
	NodeP50Ms        float64         `json:"node_p50_ms"`
	CPUThrottledUsec uint64          `json:"cpu_throttled_usec"`
	RecommendedName  string          `json:"recommended_name"`
	Rationale        string          `json:"rationale"`
	Profiles         []TimingProfile `json:"profiles"`
}

type SystemStatus struct {
	State                ClusterState    `json:"state"`
	Ready                bool            `json:"ready"`
	BootID               string          `json:"boot_id"`
	StartedAt            time.Time       `json:"started_at"`
	UptimeSec            int64           `json:"uptime_sec"`
	Reason               string          `json:"reason,omitempty"`
	ActiveRunID          string          `json:"active_run_id,omitempty"`
	CooldownRemainingSec int             `json:"cooldown_remaining_sec"`
	Memory               MemoryMetrics   `json:"memory"`
	CPU                  CPUMetrics      `json:"cpu"`
	Pool                 PoolMetrics     `json:"pool"`
	Timing               *TimingConfig   `json:"timing,omitempty"`
	Topology             ClusterTopology `json:"topology"`
	Limitations          []string        `json:"limitations"`
}

type OptionLimits struct {
	MinConcurrency int `json:"min_concurrency"`
	MaxConcurrency int `json:"max_concurrency"`
	MinDurationSec int `json:"min_duration_sec"`
	MaxDurationSec int `json:"max_duration_sec"`
	MinLatencyMs   int `json:"min_latency_ms"`
	MaxLatencyMs   int `json:"max_latency_ms"`
}

type ScenarioOptions struct {
	Concurrency int `json:"concurrency"`
	DurationSec int `json:"duration_sec"`
	LatencyMs   int `json:"latency_ms,omitempty"`
}

type Scenario struct {
	ID                   string          `json:"id"`
	Code                 string          `json:"code"`
	Title                string          `json:"title"`
	Description          string          `json:"description"`
	WhatWillFail         string          `json:"what_will_fail"`
	Impact               string          `json:"impact"`
	ExpectedObservations []string        `json:"expected_observations"`
	MaxDurationSec       int             `json:"max_duration_sec"`
	Destructive          bool            `json:"destructive"`
	SupportsLatency      bool            `json:"supports_latency"`
	DefaultOptions       ScenarioOptions `json:"default_options"`
	Limits               OptionLimits    `json:"limits"`
}

type RunRequest struct {
	ScenarioID string          `json:"scenario_id"`
	Options    ScenarioOptions `json:"options"`
}

type RunEvent struct {
	RunID            string            `json:"run_id"`
	Sequence         int               `json:"sequence"`
	Timestamp        time.Time         `json:"timestamp"`
	ElapsedMs        int64             `json:"elapsed_ms"`
	Phase            RunState          `json:"phase"`
	Type             string            `json:"type"`
	Component        string            `json:"component,omitempty"`
	NodeID           string            `json:"node_id,omitempty"`
	PatroniRole      string            `json:"patroni_role,omitempty"`
	InRecovery       *bool             `json:"in_recovery,omitempty"`
	Timeline         int               `json:"timeline,omitempty"`
	ReplicationState string            `json:"replication_state,omitempty"`
	DCSStatus        string            `json:"dcs_status,omitempty"`
	HAProxyState     string            `json:"haproxy_state,omitempty"`
	OperationID      string            `json:"operation_id,omitempty"`
	TxOutcome        string            `json:"tx_outcome,omitempty"`
	ErrorClass       string            `json:"error_class,omitempty"`
	Message          string            `json:"message"`
	Details          map[string]string `json:"details,omitempty"`
}

type OperationTrace struct {
	OperationID             string     `json:"operation_id"`
	ClientID                string     `json:"client_id"`
	Sequence                int        `json:"sequence"`
	Phase                   RunState   `json:"phase"`
	PayloadHash             string     `json:"payload_hash"`
	RequestedValue          string     `json:"requested_value"`
	InvokedAt               time.Time  `json:"invoked_at"`
	CompletedAt             time.Time  `json:"completed_at"`
	OriginalOutcome         string     `json:"original_outcome"` // confirmed_committed, definitely_failed, uncertain
	ReconcileQueryAt        *time.Time `json:"reconcile_query_at,omitempty"`
	ReconciledOutcome       string     `json:"reconciled_outcome"` // confirmed_committed, reconciled_committed, reconciled_not_committed, duplicate_prevented, reconciliation_failed
	DuplicatePrevented      bool       `json:"duplicate_prevented"`
	PayloadMismatchRejected bool       `json:"payload_mismatch_rejected"`
	FinalDBPresent          bool       `json:"final_db_present"`
	ServedPort              int        `json:"served_port,omitempty"`
	LatencyMs               float64    `json:"latency_ms"`
}

type TransactionSummary struct {
	AttemptedWrites       int `json:"attempted_writes"`
	ConfirmedWrites       int `json:"confirmed_writes"`
	DefinitelyFailed      int `json:"definitely_failed"`
	FailedClientWrites    int `json:"failed_client_writes"`
	UncertainOutcomes     int `json:"uncertain_outcomes"`
	UncertainCommitted    int `json:"uncertain_committed"`
	UncertainRolledBack   int `json:"uncertain_rolled_back"`
	DuplicateBlockedCount int `json:"duplicate_blocked_count"`
	PayloadMismatchCount  int `json:"payload_mismatch_count"`
	ReconciliationFailed  int `json:"reconciliation_failed"`
}

type SafetyInvariantResult struct {
	ID       string   `json:"id"`
	Name     string   `json:"name"`
	Passed   bool     `json:"passed"`
	Evidence string   `json:"evidence"`
	Sources  []string `json:"sources"`
}

type ConsistencyCheckResult struct {
	Model           string   `json:"model"`
	CheckedOps      int      `json:"checked_ops"`
	Valid           bool     `json:"valid"`
	RealtimeOrderOK bool     `json:"realtime_order_ok"`
	SequentialLegal bool     `json:"sequential_legal"`
	Violations      []string `json:"violations,omitempty"`
}

type RTOBreakdown struct {
	FailureDetectedMs     int64   `json:"failure_detected_ms"`
	ElectionMs            int64   `json:"election_ms"`
	ElectionStatus        string  `json:"election_status,omitempty"`
	PromotionMs           int64   `json:"promotion_ms"`
	PromotionStatus       string  `json:"promotion_status,omitempty"`
	HAProxyRecoveryMs     int64   `json:"haproxy_recovery_ms"`
	HAProxyRecoveryStatus string  `json:"haproxy_recovery_status,omitempty"`
	FirstSQLReadMs        int64   `json:"first_sql_read_ms"`
	FirstSQLReadStatus    string  `json:"first_sql_read_status,omitempty"`
	FirstSQLWriteMs       int64   `json:"first_sql_write_ms"`
	FirstSQLWriteStatus   string  `json:"first_sql_write_status,omitempty"`
	PoolRecoveryMs        int64   `json:"pool_recovery_ms"`
	PoolRecoveryStatus    string  `json:"pool_recovery_status,omitempty"`
	RejoinMs              int64   `json:"rejoin_ms"`
	TotalRTOMs            int64   `json:"total_rto_ms"`
	RTOStatus             string  `json:"rto_status"`
	AvailabilityPct       float64 `json:"availability_pct"`
	MeasurementWindow     string  `json:"measurement_window"`
}

type RPOAnalysis struct {
	ReplicationMode             string `json:"replication_mode"`
	AcknowledgedWritesLost      int    `json:"acknowledged_writes_lost"`
	AcknowledgedWritesRecovered int    `json:"acknowledged_writes_recovered"`
	UncertainReconciledCommit   int    `json:"uncertain_reconciled_committed"`
	UncertainReconciledAbsent   int    `json:"uncertain_reconciled_absent"`
	EstimatedRPOMs              *int64 `json:"estimated_rpo_ms,omitempty"`
	EstimatedRPOStatus          string `json:"estimated_rpo_status"`
	Note                        string `json:"note"`
}

type TestRun struct {
	SchemaVersion      string                  `json:"schema_version"`
	ChecksumSHA256     string                  `json:"checksum_sha256,omitempty"`
	ID                 string                  `json:"id"`
	BootID             string                  `json:"boot_id"`
	ScenarioID         string                  `json:"scenario_id"`
	ScenarioCode       string                  `json:"scenario_code"`
	ScenarioTitle      string                  `json:"scenario_title"`
	State              RunState                `json:"state"`
	StartedAt          time.Time               `json:"started_at"`
	EndedAt            *time.Time              `json:"ended_at,omitempty"`
	DurationMs         int64                   `json:"duration_ms"`
	Options            ScenarioOptions         `json:"options"`
	OriginalLeader     string                  `json:"original_leader,omitempty"`
	PromotedLeader     string                  `json:"promoted_leader,omitempty"`
	ReplicaNode        string                  `json:"replica_node,omitempty"`
	RecoveryDurationMs int64                   `json:"recovery_duration_ms"`
	ElectionDurationMs int64                   `json:"election_duration_ms"`
	TotalRequests      int                     `json:"total_requests"`
	FailedRequests     int                     `json:"failed_requests"`
	P50LatencyMs       float64                 `json:"p50_latency_ms"`
	P95LatencyMs       float64                 `json:"p95_latency_ms"`
	P99LatencyMs       float64                 `json:"p99_latency_ms"`
	HAProxyRoutedPort  int                     `json:"haproxy_routed_port,omitempty"`
	SQLVerified        bool                    `json:"sql_verified"`
	CleanupStatus      string                  `json:"cleanup_status"`
	Error              string                  `json:"error,omitempty"`
	Transactions       TransactionSummary      `json:"transactions"`
	RTO                *RTOBreakdown           `json:"rto,omitempty"`
	RPO                *RPOAnalysis            `json:"rpo,omitempty"`
	TimingSnapshot     *TimingConfig           `json:"timing_snapshot,omitempty"`
	ResourceSnapshot   *MemoryMetrics          `json:"resource_snapshot,omitempty"`
	PoolMetrics        *PoolMetrics            `json:"pool_metrics,omitempty"`
	Invariants         []SafetyInvariantResult `json:"invariants,omitempty"`
	Consistency        *ConsistencyCheckResult `json:"consistency,omitempty"`
	OperationTraces    []OperationTrace        `json:"operation_traces,omitempty"`
	Events             []RunEvent              `json:"events"`
	TopologyBefore     *ClusterTopology        `json:"topology_before,omitempty"`
	TopologyAfter      *ClusterTopology        `json:"topology_after,omitempty"`
}

type MetricsSummary struct {
	BootID              string    `json:"boot_id"`
	TotalRuns           int       `json:"total_runs"`
	CompletedRuns       int       `json:"completed_runs"`
	FailedRuns          int       `json:"failed_runs"`
	CancelledRuns       int       `json:"cancelled_runs"`
	SuccessRatePct      *float64  `json:"success_rate_pct"`
	LatestRecoveryMs    *int64    `json:"latest_recovery_ms"`
	AvgRecoveryMs       *float64  `json:"avg_recovery_ms"`
	RequestErrorRatePct *float64  `json:"request_error_rate_pct"`
	RecentRuns          []TestRun `json:"recent_runs"`
}

type APIError struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}
