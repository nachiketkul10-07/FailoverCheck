package api

import (
	"bytes"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"testing"

	"failovercheck/internal/cluster"
	"failovercheck/internal/config"
	"failovercheck/internal/runner"
)

func newTestServer() *Server {
	cfg := config.Load()
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	sup := cluster.NewSupervisor(cfg)
	mgr := cluster.NewManager(cfg, sup, logger)
	orch := runner.NewOrchestrator(cfg, mgr, logger)
	return NewServer(cfg, mgr, orch, logger)
}

func TestLivenessIndependentOfCluster(t *testing.T) {
	srv := newTestServer()
	req := httptest.NewRequest(http.MethodGet, "/health/live", nil)
	rec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", rec.Code)
	}
}

func TestSecurityRejectsArbitraryFieldsAndDisallowedScenario(t *testing.T) {
	srv := newTestServer()

	// 1. Wrong Content-Type
	req := httptest.NewRequest(http.MethodPost, "/api/v1/runs", bytes.NewBufferString(`{"scenario_id":"fc-01-primary-crash"}`))
	req.Header.Set("Content-Type", "text/plain")
	rec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusUnsupportedMediaType {
		t.Fatalf("expected 415 for non-JSON content type, got %d", rec.Code)
	}

	// 2. Unknown fields (e.g. arbitrary SQL/shell injection attempt)
	req2 := httptest.NewRequest(http.MethodPost, "/api/v1/runs", bytes.NewBufferString(`{"scenario_id":"fc-01-primary-crash","sql":"DROP TABLE x"}`))
	req2.Header.Set("Content-Type", "application/json")
	rec2 := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec2, req2)
	if rec2.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for unknown field, got %d", rec2.Code)
	}

	// 3. Disallowed scenario ID
	req3 := httptest.NewRequest(http.MethodPost, "/api/v1/runs", bytes.NewBufferString(`{"scenario_id":"rm -rf /"}`))
	req3.Header.Set("Content-Type", "application/json")
	rec3 := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec3, req3)
	if rec3.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for disallowed scenario, got %d", rec3.Code)
	}

	// 4. Valid scenario while cluster is initializing -> 503 cluster_not_ready
	req4 := httptest.NewRequest(http.MethodPost, "/api/v1/runs", bytes.NewBufferString(`{"scenario_id":"fc-01-primary-crash"}`))
	req4.Header.Set("Content-Type", "application/json")
	rec4 := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec4, req4)
	if rec4.Code != http.StatusServiceUnavailable {
		t.Fatalf("expected 503 when cluster not ready, got %d", rec4.Code)
	}
	var errBody map[string]string
	_ = json.Unmarshal(rec4.Body.Bytes(), &errBody)
	if errBody["code"] != "cluster_not_ready" {
		t.Fatalf("expected cluster_not_ready, got %v", errBody)
	}
}

func TestOperatorAuthProtectsRecoverAndTimingApply(t *testing.T) {
	cfg := config.Load()
	cfg.IsRender = true
	cfg.OperatorToken = "test-op-token"
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	sup := cluster.NewSupervisor(cfg)
	mgr := cluster.NewManager(cfg, sup, logger)
	orch := runner.NewOrchestrator(cfg, mgr, logger)
	srv := NewServer(cfg, mgr, orch, logger)

	// Unauthenticated /system/recover -> 401
	rec1 := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec1, httptest.NewRequest(http.MethodPost, "/api/v1/system/recover", nil))
	if rec1.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 for unauthenticated /system/recover, got %d", rec1.Code)
	}

	// Unauthenticated /timing/apply -> 401
	req2 := httptest.NewRequest(http.MethodPost, "/api/v1/timing/apply", bytes.NewBufferString(`{"loop_wait":2,"retry_timeout":3,"ttl":10}`))
	req2.Header.Set("Content-Type", "application/json")
	rec2 := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec2, req2)
	if rec2.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 for unauthenticated /timing/apply, got %d", rec2.Code)
	}

	// Authorized invalid timing invariant -> 400 or 409 (if cluster not ready)
	req3 := httptest.NewRequest(http.MethodPost, "/api/v1/timing/apply", bytes.NewBufferString(`{"loop_wait":2,"retry_timeout":5,"ttl":10}`))
	req3.Header.Set("Content-Type", "application/json")
	req3.Header.Set("Authorization", "Bearer test-op-token")
	rec3 := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec3, req3)
	if rec3.Code != http.StatusConflict && rec3.Code != http.StatusBadRequest {
		t.Fatalf("expected 409 or 400, got %d", rec3.Code)
	}
}
