package agent

import (
	"context"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"failovercheck/internal/agentclient"
	"failovercheck/internal/target"
	"failovercheck/internal/workload"
)

func TestPersistentStateAcrossRestart(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "state.json")

	st, err := LoadState(path)
	if err != nil {
		t.Fatalf("LoadState: %v", err)
	}
	if err := st.SavePending("job-99", agentclient.CompleteRequest{LeaseToken: "l1", Status: "passed"}); err != nil {
		t.Fatalf("SavePending: %v", err)
	}

	reloaded, err := LoadState(path)
	if err != nil {
		t.Fatalf("reload LoadState: %v", err)
	}
	pending := reloaded.ListPending()
	if len(pending) != 1 || pending["job-99"].Status != "passed" {
		t.Fatalf("expected persisted pending job-99, got %+v", pending)
	}
	if err := reloaded.RemovePending("job-99"); err != nil {
		t.Fatalf("RemovePending: %v", err)
	}
	if len(reloaded.ListPending()) != 0 {
		t.Fatalf("expected 0 pending after RemovePending")
	}
}

func TestCheckPrerequisitesHonestNotSupported(t *testing.T) {
	caps := target.Capabilities{PostgresConnected: true}
	for _, sc := range []string{"fc-01-primary-crash", "fc-02-planned-switchover", "fc-03-network-interruption", "fc-07-dcs-isolation"} {
		reason := checkPrerequisites(sc, caps)
		if !strings.Contains(reason, "Not supported") {
			t.Fatalf("expected Not supported for %s without adapters, got %q", sc, reason)
		}
	}
	if reason := checkPrerequisites("fc-06-replication-health", caps); reason != "" {
		t.Fatalf("expected fc-06 supported on connected postgres, got %q", reason)
	}
}

func TestSnapshotHashIgnoresSampledAtAndBackoffBounded(t *testing.T) {
	s1 := target.DiscoverySnapshot{
		SampledAt:    time.Date(2026, 12, 28, 0, 0, 0, 0, time.UTC),
		TopologyType: "streaming_replication",
		Capabilities: target.Capabilities{PostgresConnected: true, HasReplica: true},
	}
	s2 := s1
	s2.SampledAt = s1.SampledAt.Add(30 * time.Second)
	if snapshotHash(s1) != snapshotHash(s2) {
		t.Fatalf("expected identical hash when only SampledAt differs")
	}

	s3 := s1
	s3.Capabilities.HasPatroni = true
	if snapshotHash(s1) == snapshotHash(s3) {
		t.Fatalf("expected different hash when capabilities change")
	}

	for f := 1; f <= 8; f++ {
		d := nextBackoff(f, 2*time.Second, 60*time.Second)
		if d < 2*time.Second || d > 70*time.Second {
			t.Fatalf("unexpected backoff duration %v for failure=%d", d, f)
		}
	}
}

func TestValidateLabSchemaRejectsSQLInjection(t *testing.T) {
	s, err := target.ValidateLabSchema("")
	if err != nil || s != "failovercheck_lab" {
		t.Fatalf("expected default failovercheck_lab, got %q err=%v", s, err)
	}
	if s, err := target.ValidateLabSchema("fc_custom_lab"); err != nil || s != "fc_custom_lab" {
		t.Fatalf("expected valid custom schema, got %q err=%v", s, err)
	}
	for _, bad := range []string{"public", "public; DROP TABLE users", "123bad", "Failover", "a-b"} {
		if _, err := target.ValidateLabSchema(bad); err == nil {
			t.Fatalf("expected invalid schema %q to be rejected", bad)
		}
	}
}

func TestExportedWorkloadHelpersRejectUnsafeIdentifiers(t *testing.T) {
	for _, bad := range []string{"public", "public; DROP TABLE users", "123bad", "a-b", "fc.lab"} {
		if _, err := workload.NewRunnerInSchema(nil, "run-1", bad); err == nil {
			t.Fatalf("expected NewRunnerInSchema to reject %q", bad)
		}
	}
	if r, err := workload.NewRunnerInSchema(nil, "run-1", "failovercheck_lab"); err != nil || r == nil {
		t.Fatalf("expected NewRunnerInSchema to accept failovercheck_lab, got err=%v", err)
	}

	for _, badRef := range []string{"public.fc_workload_ops", "fc_workload_ops; DROP TABLE users", "a.b.c", "123bad"} {
		if err := workload.ExecIdempotentWriteInTable(context.Background(), nil, badRef, "op-1", "run-1", "c-1", 1, "p", "baseline"); err == nil {
			t.Fatalf("expected ExecIdempotentWriteInTable to reject %q", badRef)
		}
	}
}
