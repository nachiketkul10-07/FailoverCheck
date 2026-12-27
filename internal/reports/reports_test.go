package reports

import (
	"encoding/json"
	"strings"
	"testing"
	"time"

	"failovercheck/internal/models"
)

func TestReportGenerators(t *testing.T) {
	now := time.Now().UTC()
	run := &models.TestRun{
		ID:                 "11111111-1111-1111-1111-111111111111",
		BootID:             "boot-1",
		ScenarioID:         "fc-01-primary-crash",
		ScenarioCode:       "FC-01",
		ScenarioTitle:      "Unexpected primary failure & Patroni promotion",
		State:              models.RunCompleted,
		StartedAt:          now,
		DurationMs:         12400,
		OriginalLeader:     "pg-a",
		PromotedLeader:     "pg-b",
		RecoveryDurationMs: 10200,
		HAProxyRoutedPort:  5433,
		SQLVerified:        true,
		Transactions: models.TransactionSummary{
			AttemptedWrites:       20,
			ConfirmedWrites:       17,
			FailedClientWrites:    3,
			DuplicateBlockedCount: 1,
		},
		Events: []models.RunEvent{
			{RunID: "11111111-1111-1111-1111-111111111111", Sequence: 1, Timestamp: now, Phase: models.RunAccepted, Type: "run_accepted", Message: "Accepted"},
		},
	}

	j, err := GenerateJSON(run)
	if err != nil {
		t.Fatalf("GenerateJSON: %v", err)
	}
	var parsed models.TestRun
	if err := json.Unmarshal(j, &parsed); err != nil {
		t.Fatalf("unmarshal json: %v", err)
	}
	if parsed.PromotedLeader != "pg-b" {
		t.Fatalf("unexpected promoted leader: %s", parsed.PromotedLeader)
	}

	h, err := GenerateHTML(run)
	if err != nil {
		t.Fatalf("GenerateHTML: %v", err)
	}
	if !strings.Contains(string(h), "FailoverCheck Evidence Report") {
		t.Fatal("HTML report missing title")
	}

	x, err := GenerateJUnitXML(run)
	if err != nil {
		t.Fatalf("GenerateJUnitXML: %v", err)
	}
	if !strings.Contains(string(x), "<testsuite") || !strings.Contains(string(x), `failures="0"`) {
		t.Fatalf("unexpected JUnit XML: %s", string(x))
	}

	// Verify checksum integrity & tampering detection
	var fromJSON models.TestRun
	if err := json.Unmarshal(j, &fromJSON); err != nil {
		t.Fatalf("unmarshal json: %v", err)
	}
	if ok, _, _ := VerifyRunChecksum(&fromJSON); !ok {
		t.Fatal("expected valid checksum on generated JSON report")
	}
	fromJSON.RecoveryDurationMs = 1 // tamper
	if ok, _, _ := VerifyRunChecksum(&fromJSON); ok {
		t.Fatal("expected checksum mismatch after tampering")
	}
}
