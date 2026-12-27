package api

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"
	"strings"
	"time"

	"failovercheck/internal/cluster"
	"failovercheck/internal/config"
	"failovercheck/internal/models"
	"failovercheck/internal/reports"
	"failovercheck/internal/runner"
	"failovercheck/internal/security"

	"github.com/go-chi/chi/v5"
	"github.com/go-chi/chi/v5/middleware"
)

type Server struct {
	cfg    config.Config
	mgr    *cluster.Manager
	orch   *runner.Orchestrator
	logger *slog.Logger
	router chi.Router
}

func NewServer(cfg config.Config, mgr *cluster.Manager, orch *runner.Orchestrator, logger *slog.Logger) *Server {
	s := &Server{
		cfg:    cfg,
		mgr:    mgr,
		orch:   orch,
		logger: logger,
	}
	s.router = s.buildRouter()
	return s
}

func (s *Server) Handler() http.Handler {
	return s.router
}

func (s *Server) buildRouter() chi.Router {
	r := chi.NewRouter()
	r.Use(middleware.Recoverer)
	r.Use(security.SecurityHeadersMiddleware)
	r.Use(security.StrictCORSMiddleware(s.cfg.CORSAllowOrigins))
	r.Use(security.MaxBodyBytes(16 * 1024))
	r.Use(security.RequireJSONForPOST)

	readLimiter := security.NewIPRateLimiter(120, 40, s.cfg.TrustProxyHeaders, s.cfg.TrustCloudflareHeaders)
	writeLimiter := security.NewIPRateLimiter(12, 4, s.cfg.TrustProxyHeaders, s.cfg.TrustCloudflareHeaders)
	opAuth := security.RequireOperatorAuth(s.cfg.OperatorToken, s.cfg.IsRender)

	r.Get("/health/live", s.handleLive)

	r.Route("/api/v1", func(api chi.Router) {
		api.With(security.RateLimitMiddleware(readLimiter)).Group(func(g chi.Router) {
			g.Get("/status", s.handleStatus)
			g.Get("/scenarios", s.handleScenarios)
			g.Get("/runs", s.handleListRuns)
			g.Get("/runs/{runId}", s.handleGetRun)
			g.Get("/runs/{runId}/events", s.handleGetRunEvents)
			g.Get("/runs/{runId}/report", s.handleGetReport)
			g.Get("/metrics", s.handleMetrics)
			g.Get("/cluster/topology", s.handleTopology)
			g.Get("/timing", s.handleGetTiming)
			g.Get("/openapi.json", s.handleOpenAPI)
		})
		api.With(security.RateLimitMiddleware(writeLimiter)).Group(func(g chi.Router) {
			g.Post("/runs", s.handleStartRun)
			g.Post("/runs/{runId}/cancel", s.handleCancelRun)
			g.Post("/timing/recommend", s.handleRecommendTiming)
			g.With(opAuth).Post("/timing/apply", s.handleApplyTiming)
			g.With(opAuth).Post("/system/recover", s.handleRecover)
		})
	})

	return r
}

func (s *Server) handleLive(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"status":  "alive",
		"boot_id": s.cfg.BootID,
	})
}

func (s *Server) handleStatus(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), 3*time.Second)
	defer cancel()

	st, reason := s.mgr.State()
	sup := s.mgr.Supervisor()
	topo := sup.CurrentTopology(ctx)
	mem := sup.ReadMemoryMetrics()
	cpu := sup.ReadCPUMetrics()
	pool := s.mgr.PoolMetrics(ctx)
	timing, _ := sup.ReadPatroniTiming(ctx)

	writeJSON(w, http.StatusOK, models.SystemStatus{
		State:                st,
		Ready:                st == models.ClusterReady,
		BootID:               s.cfg.BootID,
		StartedAt:            s.cfg.StartedAt,
		UptimeSec:            int64(time.Since(s.cfg.StartedAt).Seconds()),
		Reason:               reason,
		ActiveRunID:          s.orch.ActiveRunID(),
		CooldownRemainingSec: s.orch.CooldownRemainingSec(),
		Memory:               mem,
		CPU:                  cpu,
		Pool:                 pool,
		Timing:               timing,
		Topology:             topo,
		Limitations: []string{
			"Single-host laboratory: PostgreSQL primary, replica, and etcd share one container and cannot survive host/AZ failure.",
			"Single etcd member is a 1-member quorum and cannot tolerate etcd member failures.",
			"Asynchronous WAL streaming can lose acknowledged writes if the primary crashes before WAL reaches the standby.",
			"Render Free spins down after 15 minutes of inactivity (~1 min cold start) and uses an ephemeral filesystem.",
		},
	})
}

func (s *Server) handleScenarios(w http.ResponseWriter, r *http.Request) {
	st, _ := s.mgr.State()
	writeJSON(w, http.StatusOK, map[string]any{
		"available": st == models.ClusterReady,
		"scenarios": runner.Catalog(),
	})
}

func (s *Server) handleStartRun(w http.ResponseWriter, r *http.Request) {
	var req models.RunRequest
	dec := json.NewDecoder(r.Body)
	dec.DisallowUnknownFields()
	if err := dec.Decode(&req); err != nil {
		security.WriteJSONError(w, http.StatusBadRequest, "invalid_payload", "Malformed or disallowed JSON fields in request")
		return
	}
	run, code, errCode, errMsg := s.orch.StartRun(req)
	if errCode != "" {
		security.WriteJSONError(w, code, errCode, errMsg)
		return
	}
	writeJSON(w, code, run)
}

func (s *Server) handleListRuns(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"boot_id": s.cfg.BootID,
		"runs":    s.orch.ListRuns(),
	})
}

func (s *Server) handleGetRun(w http.ResponseWriter, r *http.Request) {
	runID := chi.URLParam(r, "runId")
	run, ok := s.orch.GetRun(runID)
	if !ok {
		security.WriteJSONError(w, http.StatusNotFound, "run_not_found", "Run ID not found in current server boot")
		return
	}
	writeJSON(w, http.StatusOK, run)
}

func (s *Server) handleGetRunEvents(w http.ResponseWriter, r *http.Request) {
	runID := chi.URLParam(r, "runId")
	run, ok := s.orch.GetRun(runID)
	if !ok {
		security.WriteJSONError(w, http.StatusNotFound, "run_not_found", "Run ID not found in current server boot")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"run_id":  run.ID,
		"boot_id": run.BootID,
		"state":   run.State,
		"events":  run.Events,
	})
}

func (s *Server) handleGetReport(w http.ResponseWriter, r *http.Request) {
	runID := chi.URLParam(r, "runId")
	run, ok := s.orch.GetRun(runID)
	if !ok {
		security.WriteJSONError(w, http.StatusNotFound, "run_not_found", "Run ID not found in current server boot")
		return
	}
	format := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("format")))
	if format == "" {
		format = "json"
	}
	switch format {
	case "json":
		data, err := reports.GenerateJSON(run)
		if err != nil {
			security.WriteJSONError(w, http.StatusInternalServerError, "report_error", "Failed to generate JSON report")
			return
		}
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="failovercheck-%s.json"`, run.ID))
		_, _ = w.Write(data)
	case "html":
		data, err := reports.GenerateHTML(run)
		if err != nil {
			security.WriteJSONError(w, http.StatusInternalServerError, "report_error", "Failed to generate HTML report")
			return
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="failovercheck-%s.html"`, run.ID))
		_, _ = w.Write(data)
	case "junit", "xml":
		data, err := reports.GenerateJUnitXML(run)
		if err != nil {
			security.WriteJSONError(w, http.StatusInternalServerError, "report_error", "Failed to generate JUnit XML report")
			return
		}
		w.Header().Set("Content-Type", "application/xml; charset=utf-8")
		w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="failovercheck-%s-junit.xml"`, run.ID))
		_, _ = w.Write(data)
	default:
		security.WriteJSONError(w, http.StatusBadRequest, "invalid_format", "Supported formats: json, html, junit")
	}
}

func (s *Server) handleCancelRun(w http.ResponseWriter, r *http.Request) {
	runID := chi.URLParam(r, "runId")
	ok, msg := s.orch.CancelRun(runID)
	if !ok {
		security.WriteJSONError(w, http.StatusConflict, "cancel_rejected", msg)
		return
	}
	writeJSON(w, http.StatusAccepted, map[string]string{"status": "cancelling", "message": msg})
}

func (s *Server) handleMetrics(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, s.orch.Metrics())
}

func (s *Server) handleTopology(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), 3*time.Second)
	defer cancel()
	writeJSON(w, http.StatusOK, s.mgr.Supervisor().CurrentTopology(ctx))
}

func (s *Server) handleGetTiming(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), 3*time.Second)
	defer cancel()
	t, err := s.mgr.Supervisor().ReadPatroniTiming(ctx)
	if err != nil {
		security.WriteJSONError(w, http.StatusServiceUnavailable, "timing_unavailable", security.SanitizeError(err))
		return
	}
	writeJSON(w, http.StatusOK, t)
}

func (s *Server) handleRecommendTiming(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), 6*time.Second)
	defer cancel()
	writeJSON(w, http.StatusOK, s.mgr.Supervisor().RecommendTimingProfiles(ctx))
}

type applyTimingReq struct {
	LoopWait     int `json:"loop_wait"`
	RetryTimeout int `json:"retry_timeout"`
	TTL          int `json:"ttl"`
}

func (s *Server) handleApplyTiming(w http.ResponseWriter, r *http.Request) {
	if !s.mgr.TryLockLifecycle() {
		security.WriteJSONError(w, http.StatusConflict, "lifecycle_busy", "Another experiment or recovery holds the cluster lifecycle lock")
		return
	}
	defer s.mgr.UnlockLifecycle()

	st, _ := s.mgr.State()
	if st != models.ClusterReady || s.orch.ActiveRunID() != "" {
		security.WriteJSONError(w, http.StatusConflict, "cluster_not_ready", "Timing changes require a healthy idle cluster")
		return
	}
	var req applyTimingReq
	dec := json.NewDecoder(r.Body)
	dec.DisallowUnknownFields()
	if err := dec.Decode(&req); err != nil {
		security.WriteJSONError(w, http.StatusBadRequest, "invalid_payload", "Invalid timing configuration JSON")
		return
	}
	valid, errs, _, _ := cluster.ValidateTimingConfig(req.LoopWait, req.RetryTimeout, req.TTL)
	if !valid {
		security.WriteJSONError(w, http.StatusBadRequest, "timing_invariant_violated", strings.Join(errs, "; "))
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
	defer cancel()
	updated, err := s.mgr.Supervisor().ApplyPatroniTiming(ctx, req.LoopWait, req.RetryTimeout, req.TTL)
	if err != nil {
		security.WriteJSONError(w, http.StatusBadGateway, "timing_apply_failed", security.SanitizeError(err))
		return
	}
	writeJSON(w, http.StatusOK, updated)
}

func (s *Server) handleRecover(w http.ResponseWriter, r *http.Request) {
	if s.orch.ActiveRunID() != "" {
		security.WriteJSONError(w, http.StatusConflict, "run_in_progress", "Cannot recover while a test run is active")
		return
	}
	code, errCode, msg := s.mgr.TryStartRecovery(context.Background())
	if errCode != "" {
		security.WriteJSONError(w, code, errCode, msg)
		return
	}
	writeJSON(w, code, map[string]string{
		"status":  "recovering",
		"message": msg,
	})
}

func (s *Server) handleOpenAPI(w http.ResponseWriter, r *http.Request) {
	spec := map[string]any{
		"openapi": "3.0.3",
		"info": map[string]string{
			"title":   "FailoverCheck API",
			"version": "2.0.0",
		},
		"paths": map[string]any{
			"/health/live":                map[string]any{"get": map[string]string{"summary": "API process liveness"}},
			"/api/v1/status":              map[string]any{"get": map[string]string{"summary": "Cluster readiness, pool, timing, and resource status"}},
			"/api/v1/scenarios":           map[string]any{"get": map[string]string{"summary": "Allowlisted failover scenarios"}},
			"/api/v1/runs":                map[string]any{"get": map[string]string{"summary": "List boot-scoped runs"}, "post": map[string]string{"summary": "Start an allowlisted failover run"}},
			"/api/v1/runs/{runId}":        map[string]any{"get": map[string]string{"summary": "Get run details, invariants, RTO/RPO, and operation traces"}},
			"/api/v1/runs/{runId}/events": map[string]any{"get": map[string]string{"summary": "Get structured run event timeline"}},
			"/api/v1/runs/{runId}/report": map[string]any{"get": map[string]string{"summary": "Download JSON/HTML/JUnit report"}},
			"/api/v1/runs/{runId}/cancel": map[string]any{"post": map[string]string{"summary": "Cancel active run"}},
			"/api/v1/metrics":             map[string]any{"get": map[string]string{"summary": "Aggregated boot metrics"}},
			"/api/v1/cluster/topology":    map[string]any{"get": map[string]string{"summary": "Live PostgreSQL/Patroni/etcd/HAProxy/Toxiproxy topology"}},
			"/api/v1/timing":              map[string]any{"get": map[string]string{"summary": "Read live Patroni timing & invariant check"}},
			"/api/v1/timing/recommend":    map[string]any{"post": map[string]string{"summary": "Measure DCS/node latency & recommend timing profiles"}},
			"/api/v1/timing/apply":        map[string]any{"post": map[string]string{"summary": "Operator-authorized dynamic Patroni timing update"}},
			"/api/v1/system/recover":      map[string]any{"post": map[string]string{"summary": "Operator-authorized single-flight cluster recovery"}},
		},
	}
	writeJSON(w, http.StatusOK, spec)
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}
