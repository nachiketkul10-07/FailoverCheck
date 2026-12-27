package agent

import (
	"path/filepath"
	"strings"
	"testing"

	"failovercheck/internal/agentclient"
	"failovercheck/internal/target"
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
