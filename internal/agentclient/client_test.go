package agentclient

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"failovercheck/internal/target"
)

func TestAgentClientLifecycle(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/agent/enroll":
			_ = json.NewEncoder(w).Encode(EnrollResponse{
				AgentID: "ag-1", TeamID: "tm-1", EnvironmentID: "env-1", AgentToken: "fca_secret",
			})
		case "/api/agent/heartbeat":
			if r.Header.Get("Authorization") != "Bearer fca_secret" {
				w.WriteHeader(http.StatusUnauthorized)
				return
			}
			_ = json.NewEncoder(w).Encode(map[string]string{"status": "ok"})
		case "/api/agent/jobs/claim":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"job": JobAssignment{ID: "job-1", ScenarioID: "fc-06-replication-health", LeaseToken: "lease-1"},
			})
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer srv.Close()

	c := New(srv.URL, "")
	ctx := context.Background()
	enr, err := c.Enroll(ctx, "fce_123", "host-a", "linux/amd64", "1.0.0")
	if err != nil || enr.AgentToken != "fca_secret" {
		t.Fatalf("enroll failed: %v %+v", err, enr)
	}
	c.AgentToken = enr.AgentToken

	if err := c.Heartbeat(ctx, "1.0.0", "host-a", "linux/amd64", target.Capabilities{PostgresConnected: true}); err != nil {
		t.Fatalf("heartbeat failed: %v", err)
	}
	job, err := c.ClaimJob(ctx)
	if err != nil || job == nil || job.ID != "job-1" {
		t.Fatalf("claim failed: %v %+v", err, job)
	}
}
