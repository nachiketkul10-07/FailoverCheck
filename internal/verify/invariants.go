package verify

import (
	"fmt"

	"failovercheck/internal/models"
)

type InvariantInput struct {
	Run                    *models.TestRun
	WritableCountPost      int
	DemotedWriteRejected   bool
	DemotedNodeTested      bool
	HAProxyRoutedToReplica bool
	LeaseExpiredOrFenced   bool
	ReaderVerified         bool
}

func EvaluateSafetyInvariants(in InvariantInput) []models.SafetyInvariantResult {
	r := in.Run
	results := make([]models.SafetyInvariantResult, 0, 8)

	// 1. At most one node is verified as a writable primary at any instant
	inv1Pass := in.WritableCountPost <= 1
	results = append(results, models.SafetyInvariantResult{
		ID:       "INV-1",
		Name:     "At most one writable primary",
		Passed:   inv1Pass,
		Evidence: fmt.Sprintf("Direct SQL pg_is_in_recovery() probes observed %d writable primary", in.WritableCountPost),
		Sources:  []string{"postgresql:pg_is_in_recovery()", "patroni:/patroni"},
	})

	// 2. Newly promoted node holds valid Patroni leadership state
	inv2Pass := true
	inv2Ev := "No promotion required in this scenario"
	if r.PromotedLeader != "" && r.TopologyAfter != nil {
		leaderNode := r.TopologyAfter.PostgresA
		if r.PromotedLeader == "pg-b" {
			leaderNode = r.TopologyAfter.PostgresB
		}
		inv2Pass = leaderNode.Role == "primary" && leaderNode.Status == "healthy"
		inv2Ev = fmt.Sprintf("Promoted node %s has Patroni role=%s status=%s TL=%d", r.PromotedLeader, leaderNode.Role, leaderNode.Status, leaderNode.Timeline)
	}
	results = append(results, models.SafetyInvariantResult{
		ID:       "INV-2",
		Name:     "Promoted node holds Patroni leadership",
		Passed:   inv2Pass,
		Evidence: inv2Ev,
		Sources:  []string{"patroni:/patroni", "etcd:/health"},
	})

	// 3. Demoted / standby node cannot continue accepting successful application writes
	inv3Pass := in.DemotedNodeTested && in.DemotedWriteRejected && in.ReaderVerified
	inv3Ev := fmt.Sprintf("Standby write-rejection tested=%v rejected(25006)=%v, HAProxy reader verified=%v", in.DemotedNodeTested, in.DemotedWriteRejected, in.ReaderVerified)
	results = append(results, models.SafetyInvariantResult{
		ID:       "INV-3",
		Name:     "Standby/demoted node rejects writes",
		Passed:   inv3Pass,
		Evidence: inv3Ev,
		Sources:  []string{"postgresql:read_only_probe(25006)", "haproxy:6433"},
	})

	// 4. HAProxy must not route new write connections to a replica
	inv4Pass := !in.HAProxyRoutedToReplica && r.SQLVerified
	results = append(results, models.SafetyInvariantResult{
		ID:       "INV-4",
		Name:     "HAProxy routes writes only to primary",
		Passed:   inv4Pass,
		Evidence: fmt.Sprintf("HAProxy routed verified write to port :%d (routedToReplica=%v)", r.HAProxyRoutedPort, in.HAProxyRoutedToReplica),
		Sources:  []string{"haproxy:6432", "postgresql:inet_server_port()"},
	})

	// 5. Replica does not become primary before old leader is fenced/lease expires
	inv5Pass := in.LeaseExpiredOrFenced
	results = append(results, models.SafetyInvariantResult{
		ID:       "INV-5",
		Name:     "Old leader fenced or lease expired before promotion",
		Passed:   inv5Pass,
		Evidence: fmt.Sprintf("Lease/fencing verified=%v (election_ms=%d)", in.LeaseExpiredOrFenced, r.ElectionDurationMs),
		Sources:  []string{"s6-svstat", "etcd:ttl", "patroni:/patroni"},
	})

	// 6. Each logical operation ID has one final reconciled outcome
	seenOps := make(map[string]struct{}, len(r.OperationTraces))
	uniqueOps := true
	for _, op := range r.OperationTraces {
		if _, dup := seenOps[op.OperationID]; dup {
			uniqueOps = false
			break
		}
		seenOps[op.OperationID] = struct{}{}
	}
	inv6Pass := uniqueOps && r.Transactions.ReconciliationFailed == 0
	results = append(results, models.SafetyInvariantResult{
		ID:       "INV-6",
		Name:     "Unique reconciled outcome per operation_id",
		Passed:   inv6Pass,
		Evidence: fmt.Sprintf("Tracked %d unique operations, reconciliation_failed=%d, duplicate_blocked=%d", len(seenOps), r.Transactions.ReconciliationFailed, r.Transactions.DuplicateBlockedCount),
		Sources:  []string{"postgresql:fc_workload_ops"},
	})

	// 7. Completed experiments verify the final cluster topology
	inv7Pass := r.TopologyAfter != nil && r.TopologyAfter.Replication.Healthy && r.CleanupStatus == "healthy"
	results = append(results, models.SafetyInvariantResult{
		ID:       "INV-7",
		Name:     "Final cluster topology & replication verified",
		Passed:   inv7Pass,
		Evidence: fmt.Sprintf("cleanup_status=%s, replication_healthy=%v", r.CleanupStatus, r.TopologyAfter != nil && r.TopologyAfter.Replication.Healthy),
		Sources:  []string{"postgresql:pg_stat_replication", "patroni:/patroni"},
	})

	// 8. Unsuccessful experiment must not be marked completed; all 7 safety invariants must hold
	inv8Pass := r.State != models.RunCompleted || (r.SQLVerified && inv1Pass && inv2Pass && inv3Pass && inv4Pass && inv5Pass && inv6Pass && inv7Pass)
	results = append(results, models.SafetyInvariantResult{
		ID:       "INV-8",
		Name:     "Truthful terminal run state",
		Passed:   inv8Pass,
		Evidence: fmt.Sprintf("state=%s, sql_verified=%v, inv1..7=%v", r.State, r.SQLVerified, inv1Pass && inv2Pass && inv3Pass && inv4Pass && inv5Pass && inv6Pass && inv7Pass),
		Sources:  []string{"orchestrator:state_machine"},
	})

	return results
}
