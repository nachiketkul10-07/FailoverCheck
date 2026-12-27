package verify

import (
	"testing"
	"time"

	"failovercheck/internal/models"
)

func TestCheckKeyedRegisterHistory(t *testing.T) {
	now := time.Now().UTC()
	traces := []models.OperationTrace{
		{
			OperationID:       "op-1",
			Sequence:          1,
			PayloadHash:       "hash-a",
			InvokedAt:         now,
			CompletedAt:       now.Add(5 * time.Millisecond),
			OriginalOutcome:   "confirmed_committed",
			ReconciledOutcome: "confirmed_committed",
			FinalDBPresent:    true,
		},
		{
			OperationID:       "op-2",
			Sequence:          2,
			PayloadHash:       "hash-b",
			InvokedAt:         now.Add(10 * time.Millisecond),
			CompletedAt:       now.Add(20 * time.Millisecond),
			OriginalOutcome:   "uncertain",
			ReconciledOutcome: "reconciled_not_committed",
			FinalDBPresent:    false,
		},
	}

	res := CheckKeyedRegisterHistory(traces)
	if !res.Valid || !res.RealtimeOrderOK || !res.SequentialLegal {
		t.Fatalf("expected valid consistency check, got %+v", res)
	}

	// Inject a violation: committed but absent in final DB
	traces[0].FinalDBPresent = false
	bad := CheckKeyedRegisterHistory(traces)
	if bad.Valid || bad.SequentialLegal || len(bad.Violations) == 0 {
		t.Fatalf("expected sequential violation, got %+v", bad)
	}
}

func TestEvaluateSafetyInvariants(t *testing.T) {
	run := &models.TestRun{
		ID:                "run-1",
		State:             models.RunCompleted,
		PromotedLeader:    "pg-b",
		HAProxyRoutedPort: 5433,
		SQLVerified:       true,
		CleanupStatus:     "healthy",
		TopologyAfter: &models.ClusterTopology{
			PostgresA:   models.ComponentHealth{Name: "pg-a", Status: "healthy", Role: "replica", Timeline: 2},
			PostgresB:   models.ComponentHealth{Name: "pg-b", Status: "healthy", Role: "primary", Timeline: 2},
			Replication: models.ReplicationInfo{Healthy: true, State: "streaming"},
		},
	}
	invs := EvaluateSafetyInvariants(InvariantInput{
		Run:                    run,
		WritableCountPost:      1,
		WritableCountProbeOK:   true,
		DemotedWriteRejected:   true,
		DemotedNodeTested:      true,
		HAProxyRoutedToReplica: false,
		LeaseExpiredOrFenced:   true,
		ReaderVerified:         true,
	})
	for _, inv := range invs {
		if !inv.Passed {
			t.Fatalf("expected %s to pass, got %+v", inv.ID, inv)
		}
	}

	// Regression: failed probe, replica routing, or missing fencing must fail invariants
	invsFail := EvaluateSafetyInvariants(InvariantInput{
		Run:                    run,
		WritableCountPost:      1,
		WritableCountProbeOK:   false,
		DemotedWriteRejected:   false,
		DemotedNodeTested:      false,
		HAProxyRoutedToReplica: true,
		LeaseExpiredOrFenced:   false,
		ReaderVerified:         false,
	})
	invMap := make(map[string]bool)
	for _, inv := range invsFail {
		invMap[inv.ID] = inv.Passed
	}
	if invMap["INV-1"] || invMap["INV-3"] || invMap["INV-4"] || invMap["INV-5"] || invMap["INV-8"] {
		t.Fatalf("expected INV-1, INV-3, INV-4, INV-5, INV-8 to fail when evidence is false, got %+v", invMap)
	}
}
