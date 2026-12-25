package verify

import (
	"fmt"
	"sort"

	"failovercheck/internal/models"
)

// CheckKeyedRegisterHistory implements a Jepsen-inspired offline consistency checker
// for FailoverCheck's keyed-register append/write workload:
//   - Each operation_id is an independent register key written at most once (idempotent write).
//   - Real-time order: InvokedAt <= CompletedAt for every operation.
//   - Sequential legality: No two distinct payload hashes may commit under the same operation_id,
//     and every operation reconciled as committed must have FinalDBPresent == true.
//
// Note: This validates keyed single-write consistency for the recorded trace; it does not
// claim general multi-key serializability or full linearizability across arbitrary SQL.
func CheckKeyedRegisterHistory(traces []models.OperationTrace) models.ConsistencyCheckResult {
	res := models.ConsistencyCheckResult{
		Model:           "keyed-idempotent-register",
		CheckedOps:      len(traces),
		Valid:           true,
		RealtimeOrderOK: true,
		SequentialLegal: true,
	}

	sorted := make([]models.OperationTrace, len(traces))
	copy(sorted, traces)
	sort.Slice(sorted, func(i, j int) bool {
		if sorted[i].InvokedAt.Equal(sorted[j].InvokedAt) {
			return sorted[i].Sequence < sorted[j].Sequence
		}
		return sorted[i].InvokedAt.Before(sorted[j].InvokedAt)
	})

	committedHash := make(map[string]string, len(sorted))
	for _, op := range sorted {
		if op.CompletedAt.Before(op.InvokedAt) {
			res.RealtimeOrderOK = false
			res.Valid = false
			res.Violations = append(res.Violations, fmt.Sprintf("op %s completed before invoked", op.OperationID))
		}

		isCommitted := op.ReconciledOutcome == "confirmed_committed" ||
			op.ReconciledOutcome == "reconciled_committed" ||
			op.ReconciledOutcome == "reconciled_retried_committed"
		if isCommitted && !op.FinalDBPresent {
			res.SequentialLegal = false
			res.Valid = false
			res.Violations = append(res.Violations, fmt.Sprintf("op %s reconciled committed but absent in final DB", op.OperationID))
		}

		if isCommitted {
			if prev, exists := committedHash[op.OperationID]; exists && prev != op.PayloadHash {
				res.SequentialLegal = false
				res.Valid = false
				res.Violations = append(res.Violations, fmt.Sprintf("op %s committed twice with different payload hashes", op.OperationID))
			}
			committedHash[op.OperationID] = op.PayloadHash
		}
	}

	return res
}
