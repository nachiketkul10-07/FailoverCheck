package runner

import "failovercheck/internal/models"

var defaultLimits = models.OptionLimits{
	MinConcurrency: 1,
	MaxConcurrency: 6,
	MinDurationSec: 5,
	MaxDurationSec: 30,
	MinLatencyMs:   50,
	MaxLatencyMs:   1500,
}

func Catalog() []models.Scenario {
	return []models.Scenario{
		{
			ID:                   "fc-01-primary-crash",
			Code:                 "FC-01",
			Title:                "Unexpected primary failure & Patroni promotion",
			Description:          "Terminates the primary Patroni and PostgreSQL process group while keeping etcd and the replica alive, then observes lease expiry, replica promotion, HAProxy rerouting, pgxpool recovery, and safe rejoin.",
			WhatWillFail:         "Active primary Patroni agent and its PostgreSQL instance (SIGKILL with restart suppressed during election).",
			Impact:               "Brief write unavailability (~10-15s) until etcd leader lease expires, replica promotes, and HAProxy switches primary backend.",
			ExpectedObservations: []string{"Etcd leader lease expiry", "Patroni replica promotion", "HAProxy primary endpoint switch", "pgxpool stale-connection recovery", "Old primary safe rejoin as replica"},
			MaxDurationSec:       90,
			Destructive:          true,
			SupportsLatency:      false,
			DefaultOptions:       models.ScenarioOptions{Concurrency: 2, DurationSec: 18},
			Limits:               defaultLimits,
		},
		{
			ID:                   "fc-02-planned-switchover",
			Code:                 "FC-02",
			Title:                "Planned Patroni switchover & connection draining",
			Description:          "Verifies replica lag, performs a bounded pre-switchover connection drain, executes a graceful Patroni switchover, and verifies HAProxy writer/reader routing and zero-loss LSN handoff.",
			WhatWillFail:         "Graceful leader demotion via Patroni REST /switchover after bounded drain.",
			Impact:               "Minimal sub-second to few-second write pause during controlled role handoff.",
			ExpectedObservations: []string{"Pre-switchover drain window", "Patroni switchover acceptance", "Graceful leader step-down", "HAProxy writer/reader transition", "Verified SQL write on new primary"},
			MaxDurationSec:       60,
			Destructive:          true,
			SupportsLatency:      false,
			DefaultOptions:       models.ScenarioOptions{Concurrency: 2, DurationSec: 14},
			Limits:               defaultLimits,
		},
		{
			ID:                   "fc-03-network-interruption",
			Code:                 "FC-03",
			Title:                "TCP connection interruption & pool recovery",
			Description:          "Disables the Toxiproxy application endpoint mid-workload to sever active TCP connections, then restores it and verifies pgxpool reconnection and transaction outcome reconciliation.",
			WhatWillFail:         "Toxiproxy TCP listener on :15432 (application database path).",
			Impact:               "In-flight SQL requests fail or time out while Toxiproxy is disabled; connections recover after re-enable.",
			ExpectedObservations: []string{"Immediate TCP connection drop", "In-flight uncertain transaction tracking", "pgxpool automatic reconnection", "Post-recovery SQL verification"},
			MaxDurationSec:       45,
			Destructive:          false,
			SupportsLatency:      false,
			DefaultOptions:       models.ScenarioOptions{Concurrency: 3, DurationSec: 12},
			Limits:               defaultLimits,
		},
		{
			ID:                   "fc-04-network-latency",
			Code:                 "FC-04",
			Title:                "Network latency injection & percentile impact",
			Description:          "Injects controlled downstream network latency via Toxiproxy during concurrent writes, measuring P50/P95/P99 latency shift and recovery after toxic removal.",
			WhatWillFail:         "Adds artificial network delay to the application database path via Toxiproxy.",
			Impact:               "Elevated query latency and potential 2s statement/client timeouts if latency approaches timeout.",
			ExpectedObservations: []string{"Toxiproxy latency toxic active", "Measured P50/P95/P99 shift", "Toxic removal & latency normalization"},
			MaxDurationSec:       45,
			Destructive:          false,
			SupportsLatency:      true,
			DefaultOptions:       models.ScenarioOptions{Concurrency: 2, DurationSec: 12, LatencyMs: 350},
			Limits:               defaultLimits,
		},
		{
			ID:                   "fc-05-tx-uncertainty",
			Code:                 "FC-05",
			Title:                "Interrupted transaction & duplicate detection",
			Description:          "Interrupts concurrent writes with unique operation IDs, reconciles which uncertain writes actually committed in PostgreSQL, and verifies UNIQUE constraint and payload-hash duplicate prevention.",
			WhatWillFail:         "Brief TCP interruption during active INSERT transactions.",
			Impact:               "Demonstrates why client timeouts do not equal rolled-back commits and how idempotency keys block duplicates.",
			ExpectedObservations: []string{"Uncertain client write outcomes", "Server-side commit reconciliation", "PostgreSQL 23505 duplicate-key rejection", "Payload mismatch check"},
			MaxDurationSec:       45,
			Destructive:          false,
			SupportsLatency:      false,
			DefaultOptions:       models.ScenarioOptions{Concurrency: 4, DurationSec: 10},
			Limits:               defaultLimits,
		},
		{
			ID:                   "fc-06-replication-health",
			Code:                 "FC-06",
			Title:                "Streaming replication, R/W routing & LSN lag",
			Description:          "Runs a bounded concurrent write workload while sampling pg_stat_replication LSN progression, verifying HAProxy reader (:6433) read-only enforcement on standby without injecting a failure.",
			WhatWillFail:         "No fault injected; baseline reliability, R/W routing, and replication lag observation.",
			Impact:               "Non-destructive; verifies primary-to-replica WAL streaming and standby read-only isolation under load.",
			ExpectedObservations: []string{"Active pg_stat_replication streaming", "Reader endpoint :6433 routed to standby", "Reader write rejected (25006)", "Zero failed writes"},
			MaxDurationSec:       35,
			Destructive:          false,
			SupportsLatency:      false,
			DefaultOptions:       models.ScenarioOptions{Concurrency: 3, DurationSec: 10},
			Limits:               defaultLimits,
		},
		{
			ID:                   "fc-07-dcs-isolation",
			Code:                 "FC-07",
			Title:                "DCS connectivity isolation & self-fencing",
			Description:          "Severs Patroni-to-etcd communication via the independent Toxiproxy DCS proxy (:12379 -> :2379) to observe leader-lock renewal failure, primary self-fencing (read-only), and recovery upon DCS restoration.",
			WhatWillFail:         "Toxiproxy DCS proxy (:12379), isolating both Patroni agents from the single-member etcd DCS.",
			Impact:               "Primary demotes/self-fences to read-only when DCS lease cannot be renewed; writes pause until DCS connectivity returns. Note: single-member etcd cannot test Raft quorum loss.",
			ExpectedObservations: []string{"Independent DCS proxy disabled", "Leader-lock renewal failure & self-fencing", "At most one writable primary invariant preserved", "Cluster recovery after DCS restore"},
			MaxDurationSec:       75,
			Destructive:          true,
			SupportsLatency:      false,
			DefaultOptions:       models.ScenarioOptions{Concurrency: 2, DurationSec: 18},
			Limits:               defaultLimits,
		},
	}
}

func FindScenario(id string) (models.Scenario, bool) {
	for _, s := range Catalog() {
		if s.ID == id {
			return s, true
		}
	}
	return models.Scenario{}, false
}
