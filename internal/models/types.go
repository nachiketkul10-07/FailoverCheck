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
	HeadroomBytes uint64  `json:"headroom_bytes"`
	HeadroomMB    float64 `json:"headroom_mb"`
	UsagePercent  float64 `json:"usage_percent"`
	Source        string  `json:"source"`
}

type CPUMetrics struct {
	QuotaRaw   string  `json:"quota_raw"`
	CoresLimit float64 `json:"cores_limit"`
	UsageUsec  uint64  `json:"usage_usec"`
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
	RunID     string            `json:"run_id"`
	Sequence  int               `json:"sequence"`
	Timestamp time.Time         `json:"timestamp"`
	Phase     RunState          `json:"phase"`
	Type      string            `json:"type"`
	Message   string            `json:"message"`
	Details   map[string]string `json:"details,omitempty"`
}

type TransactionSummary struct {
	AttemptedWrites       int `json:"attempted_writes"`
	ConfirmedWrites       int `json:"confirmed_writes"`
	FailedClientWrites    int `json:"failed_client_writes"`
	UncertainOutcomes     int `json:"uncertain_outcomes"`
	UncertainCommitted    int `json:"uncertain_committed"`
	UncertainRolledBack   int `json:"uncertain_rolled_back"`
	DuplicateBlockedCount int `json:"duplicate_blocked_count"`
}

type TestRun struct {
	ID                 string             `json:"id"`
	BootID             string             `json:"boot_id"`
	ScenarioID         string             `json:"scenario_id"`
	ScenarioCode       string             `json:"scenario_code"`
	ScenarioTitle      string             `json:"scenario_title"`
	State              RunState           `json:"state"`
	StartedAt          time.Time          `json:"started_at"`
	EndedAt            *time.Time         `json:"ended_at,omitempty"`
	DurationMs         int64              `json:"duration_ms"`
	Options            ScenarioOptions    `json:"options"`
	OriginalLeader     string             `json:"original_leader,omitempty"`
	PromotedLeader     string             `json:"promoted_leader,omitempty"`
	ReplicaNode        string             `json:"replica_node,omitempty"`
	RecoveryDurationMs int64              `json:"recovery_duration_ms"`
	ElectionDurationMs int64              `json:"election_duration_ms"`
	TotalRequests      int                `json:"total_requests"`
	FailedRequests     int                `json:"failed_requests"`
	P50LatencyMs       float64            `json:"p50_latency_ms"`
	P95LatencyMs       float64            `json:"p95_latency_ms"`
	P99LatencyMs       float64            `json:"p99_latency_ms"`
	HAProxyRoutedPort  int                `json:"haproxy_routed_port,omitempty"`
	SQLVerified        bool               `json:"sql_verified"`
	CleanupStatus      string             `json:"cleanup_status"`
	Error              string             `json:"error,omitempty"`
	Transactions       TransactionSummary `json:"transactions"`
	Events             []RunEvent         `json:"events"`
	TopologyBefore     *ClusterTopology   `json:"topology_before,omitempty"`
	TopologyAfter      *ClusterTopology   `json:"topology_after,omitempty"`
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
