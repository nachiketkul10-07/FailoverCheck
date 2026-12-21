package api

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"
	"strings"
	"sync"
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
	logger      *slog.Logger
	router      chi.Router
	lifecycleMu sync.Mutex
	recovering  bool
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

	readLimiter := security.NewIPRateLimiter(120, 40, s.cfg.TrustProxyHeaders)
	writeLimiter := security.NewIPRateLimiter(12, 4, s.cfg.TrustProxyHeaders)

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
			g.Get("/openapi.json", s.handleOpenAPI)
		})
		api.With(security.RateLimitMiddleware(writeLimiter)).Group(func(g chi.Router) {
			g.Post("/runs", s.handleStartRun)
			g.Post("/runs/{runId}/cancel", s.handleCancelRun)
			g.Post("/system/recover", s.handleRecover)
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
		Topology:             topo,
		Limitations: []string{
			"Single-host laboratory: PostgreSQL primary, replica, and etcd share one container and cannot survive host/AZ failure.",
			"Single etcd member is not an HA etcd quorum.",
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
	s.lifecycleMu.Lock()
	if s.recovering {
		s.lifecycleMu.Unlock()
		security.WriteJSONError(w, http.StatusConflict, "cluster_recovering", "Cannot start a test while cluster recovery is in progress")
		return
	}
	run, code, errCode, errMsg := s.orch.StartRun(req)
	s.lifecycleMu.Unlock()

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

func (s *Server) handleRecover(w http.ResponseWriter, r *http.Request) {
	s.lifecycleMu.Lock()
	if s.recovering {
		s.lifecycleMu.Unlock()
		security.WriteJSONError(w, http.StatusConflict, "recovery_in_progress", "A cluster recovery operation is already in progress")
		return
	}
	if s.orch.ActiveRunID() != "" {
		s.lifecycleMu.Unlock()
		security.WriteJSONError(w, http.StatusConflict, "run_in_progress", "Cannot recover while a test run is active")
		return
	}
	state, _ := s.mgr.State()
	if state != models.ClusterDegraded && state != models.ClusterBlocked {
		s.lifecycleMu.Unlock()
		security.WriteJSONError(w, http.StatusConflict, "recovery_not_required", "Recovery is only available when the cluster is degraded or blocked")
		return
	}

	// Serialize recovery with run creation. The flag remains set for the full
	// recovery operation so concurrent requests cannot start overlapping work.
	s.recovering = true
	s.lifecycleMu.Unlock()

	go func() {
		defer func() {
			s.lifecycleMu.Lock()
			s.recovering = false
			s.lifecycleMu.Unlock()
		}()

		ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
		defer cancel()
		if err := s.mgr.Recover(ctx); err != nil {
			s.logger.Error("cluster recovery failed", "error", security.SanitizeError(err))
		}
	}()
	writeJSON(w, http.StatusAccepted, map[string]string{
		"status":  "recovering",
		"message": "Cluster recovery initiated",
	})
}

func (s *Server) handleOpenAPI(w http.ResponseWriter, r *http.Request) {
	spec := map[string]any{
		"openapi": "3.0.3",
		"info": map[string]string{
			"title":   "FailoverCheck API",
			"version": "1.0.0",
		},
		"paths": map[string]any{
			"/health/live":                map[string]any{"get": map[string]string{"summary": "API process liveness"}},
			"/api/v1/status":              map[string]any{"get": map[string]string{"summary": "Cluster readiness and resource status"}},
			"/api/v1/scenarios":           map[string]any{"get": map[string]string{"summary": "Allowlisted failover scenarios"}},
			"/api/v1/runs":                map[string]any{"get": map[string]string{"summary": "List boot-scoped runs"}, "post": map[string]string{"summary": "Start an allowlisted failover run"}},
			"/api/v1/runs/{runId}":        map[string]any{"get": map[string]string{"summary": "Get run details"}},
			"/api/v1/runs/{runId}/events": map[string]any{"get": map[string]string{"summary": "Get run event timeline"}},
			"/api/v1/runs/{runId}/report": map[string]any{"get": map[string]string{"summary": "Download JSON/HTML/JUnit report"}},
			"/api/v1/runs/{runId}/cancel": map[string]any{"post": map[string]string{"summary": "Cancel active run"}},
			"/api/v1/metrics":             map[string]any{"get": map[string]string{"summary": "Aggregated boot metrics"}},
			"/api/v1/cluster/topology":    map[string]any{"get": map[string]string{"summary": "Live PostgreSQL/Patroni/etcd/HAProxy/Toxiproxy topology"}},
			"/api/v1/system/recover":      map[string]any{"post": map[string]string{"summary": "Trigger safe cluster recovery"}},
		},
	}
	writeJSON(w, http.StatusOK, spec)
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}
