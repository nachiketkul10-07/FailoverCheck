package agent

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"time"

	"failovercheck/internal/adapters"
	"failovercheck/internal/agentclient"
	"failovercheck/internal/models"
	"failovercheck/internal/reports"
	"failovercheck/internal/security"
	"failovercheck/internal/target"
	"failovercheck/internal/verify"
	"failovercheck/internal/workload"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
)

var allowedScenarios = map[string]bool{
	"fc-01-primary-crash":        true,
	"fc-02-planned-switchover":   true,
	"fc-03-network-interruption": true,
	"fc-04-network-latency":      true,
	"fc-05-tx-uncertainty":       true,
	"fc-06-replication-health":   true,
	"fc-07-dcs-isolation":        true,
}

type ExecutionResult struct {
	Status       string
	ErrorMessage string
	Run          *models.TestRun
	JSONReport   []byte
	HTMLReport   []byte
	JUnitReport  []byte
	Checksum     string
}

// ExecuteJob runs an allowlisted scenario against the customer's configured target
// inside an isolated failovercheck_lab schema, never modifying customer tables.
func ExecuteJob(
	ctx context.Context,
	cfg Config,
	job agentclient.JobAssignment,
	emit func(agentclient.JobEvent),
) ExecutionResult {
	if !allowedScenarios[job.ScenarioID] {
		return ExecutionResult{Status: "not_supported", ErrorMessage: "unknown or disallowed scenario_id"}
	}

	snap := target.Discover(ctx, cfg.Target)
	if !snap.Capabilities.PostgresConnected {
		return ExecutionResult{Status: "blocked", ErrorMessage: "PostgreSQL writer endpoint unreachable"}
	}

	// Verify scenario prerequisites before touching anything
	if reason := checkPrerequisites(job.ScenarioID, snap.Capabilities); reason != "" {
		return ExecutionResult{Status: "not_supported", ErrorMessage: reason}
	}

	now := time.Now().UTC()
	run := &models.TestRun{
		SchemaVersion: "2.0.0",
		ID:            job.ID,
		BootID:        cfg.AgentID,
		ScenarioID:    job.ScenarioID,
		ScenarioCode:  job.ScenarioID[:5],
		ScenarioTitle: job.ScenarioID,
		State:         models.RunPreflight,
		StartedAt:     now,
	}

	seq := 0
	recordEv := func(phase, typ, comp, node, msg string) {
		seq++
		run.Events = append(run.Events, models.RunEvent{
			RunID:     job.ID,
			Sequence:  seq,
			Timestamp: time.Now().UTC(),
			ElapsedMs: time.Since(now).Milliseconds(),
			Phase:     models.RunState(phase),
			Type:      typ,
			Component: comp,
			NodeID:    node,
			Message:   msg,
		})
		if emit != nil {
			emit(agentclient.JobEvent{
				Seq: seq, Phase: phase, EventType: typ, Component: comp, NodeID: node, Message: msg,
			})
		}
	}

	recordEv("preflight", "discovery_completed", "agent", cfg.AgentID,
		fmt.Sprintf("Discovered topology=%s pg=%s replicas=%d", snap.TopologyType, snap.Capabilities.PGVersion, snap.Replication.StreamingReplicas))

	// FC-06 is strictly read-only diagnostics
	if job.ScenarioID == "fc-06-replication-health" {
		run.SQLVerified = snap.Writer.Reachable
		run.State = models.RunCompleted
		ended := time.Now().UTC()
		run.EndedAt = &ended
		run.DurationMs = ended.Sub(now).Milliseconds()
		run.CleanupStatus = "read_only_no_cleanup_needed"
		recordEv("completed", "diagnostics_passed", "postgresql", "writer",
			fmt.Sprintf("Verified primary=%s reader_ro=%v streaming_replicas=%d lag=%dB",
				snap.Writer.Role, snap.ReaderReadOnly, snap.Replication.StreamingReplicas, snap.Replication.ReplayLagBytes))
		return finalizeReport(run, "passed", "")
	}

	// Non-read-only scenarios use an explicit isolated schema (default: failovercheck_lab)
	labSchema, err := target.ValidateLabSchema(cfg.Target.LabSchema)
	if err != nil {
		return ExecutionResult{Status: "blocked", ErrorMessage: err.Error()}
	}

	pool, err := pgxpool.New(ctx, cfg.Target.WriterDSN)
	if err != nil {
		return ExecutionResult{Status: "failed", ErrorMessage: security.SanitizeError(err)}
	}
	defer pool.Close()

	if err := ensureIsolatedLabSchema(ctx, pool, labSchema); err != nil {
		return ExecutionResult{Status: "failed", ErrorMessage: fmt.Sprintf("isolated schema setup failed: %s", security.SanitizeError(err))}
	}
	defer cleanupLabRunRows(pool, labSchema, job.ID)

	wl, err := workload.NewRunnerInSchema(pool, job.ID, labSchema)
	if err != nil {
		return ExecutionResult{Status: "blocked", ErrorMessage: err.Error()}
	}
	wlCtx, wlCancel := context.WithCancel(ctx)
	wlDone := make(chan struct{})
	go func() {
		defer close(wlDone)
		wl.Run(wlCtx, 2)
	}()

	time.Sleep(800 * time.Millisecond)

	faultAt := time.Now().UTC()
	wl.MarkFaultInjected(faultAt)
	var recErr error

	switch job.ScenarioID {
	case "fc-05-tx-uncertainty":
		if cfg.Target.ToxiproxyURL != "" && cfg.Target.ToxiproxyPGProxy != "" {
			tx := adapters.NewToxiproxyAdapter(cfg.Target.ToxiproxyURL)
			if err := tx.SetEnabled(ctx, cfg.Target.ToxiproxyPGProxy, false); err != nil {
				recErr = err
			} else {
				recordEv("fault_injection", "tx_cut_injected", "toxiproxy", cfg.Target.ToxiproxyPGProxy, "Severed PG proxy mid-workload to generate real uncertain transaction outcomes")
				time.Sleep(1500 * time.Millisecond)
				if err := tx.SetEnabled(ctx, cfg.Target.ToxiproxyPGProxy, true); err != nil {
					recErr = err
				} else {
					wl.MarkRecoveryWindowStart(time.Now().UTC())
					recordEv("recovery_verification", "tx_cut_restored", "toxiproxy", cfg.Target.ToxiproxyPGProxy, "Restored PG proxy; reconciling uncertain writes via operation_id")
				}
			}
		} else {
			wl.MarkRecoveryWindowStart(faultAt)
			recordEv("recovery_verification", "idempotent_writes_only", "workload", "writer", "No fault proxy configured; running isolated idempotent write and duplicate/payload-mismatch verification only (no ambiguous-commit fault injected)")
			time.Sleep(1500 * time.Millisecond)
		}
	case "fc-03-network-interruption":
		tx := adapters.NewToxiproxyAdapter(cfg.Target.ToxiproxyURL)
		if err := tx.SetEnabled(ctx, cfg.Target.ToxiproxyPGProxy, false); err != nil {
			recErr = err
		} else {
			recordEv("fault_injection", "toxiproxy_disabled", "toxiproxy", cfg.Target.ToxiproxyPGProxy, "Disabled Toxiproxy PG proxy")
			time.Sleep(2500 * time.Millisecond)
			if err := tx.SetEnabled(ctx, cfg.Target.ToxiproxyPGProxy, true); err != nil {
				recErr = err
			} else {
				wl.MarkRecoveryWindowStart(time.Now().UTC())
				recordEv("routing_verification", "toxiproxy_enabled", "toxiproxy", cfg.Target.ToxiproxyPGProxy, "Restored Toxiproxy PG proxy")
			}
		}
	case "fc-04-network-latency":
		tx := adapters.NewToxiproxyAdapter(cfg.Target.ToxiproxyURL)
		if err := tx.AddLatency(ctx, cfg.Target.ToxiproxyPGProxy, 300); err != nil {
			recErr = err
		} else {
			recordEv("fault_injection", "latency_injected", "toxiproxy", cfg.Target.ToxiproxyPGProxy, "Injected 300ms latency")
			time.Sleep(2500 * time.Millisecond)
			_ = tx.RemoveLatency(ctx, cfg.Target.ToxiproxyPGProxy)
			wl.MarkRecoveryWindowStart(time.Now().UTC())
			recordEv("routing_verification", "latency_cleared", "toxiproxy", cfg.Target.ToxiproxyPGProxy, "Cleared latency toxic")
		}
	case "fc-02-planned-switchover":
		wl.PauseWrites()
		drainCtx, cancelDrain := context.WithTimeout(ctx, 3*time.Second)
		drainErr := wl.WaitDrained(drainCtx)
		cancelDrain()
		if drainErr != nil || wl.InFlight() != 0 {
			wl.ResumeWrites()
			recErr = fmt.Errorf("in-flight operations did not drain cleanly: %v", drainErr)
		} else {
			pool.Reset()
			pat := adapters.NewPatroniAdapter()
			if len(cfg.Target.PatroniURLs) == 0 {
				recErr = fmt.Errorf("no patroni_urls configured")
			} else if err := pat.Switchover(ctx, cfg.Target.PatroniURLs[0], "", ""); err != nil {
				recErr = err
			} else {
				recordEv("promotion", "switchover_triggered", "patroni", "cluster", "Triggered planned Patroni switchover")
				time.Sleep(3 * time.Second)
				wl.MarkRecoveryWindowStart(time.Now().UTC())
			}
			wl.ResumeWrites()
		}
	case "fc-01-primary-crash":
		sys := &adapters.RestrictedSystemdAdapter{
			AllowedUnit: cfg.Target.PrimaryServiceUnit,
			Enabled:     cfg.Target.AllowPrivilegedFailover,
		}
		if err := sys.StopPrimary(ctx); err != nil {
			recErr = err
		} else {
			recordEv("fault_injection", "primary_stopped", "systemd", cfg.Target.PrimaryServiceUnit, "Stopped staging primary systemd unit")
			time.Sleep(8 * time.Second)
			wl.MarkRecoveryWindowStart(time.Now().UTC())
			_ = sys.StartPrimary(context.Background())
		}
	case "fc-07-dcs-isolation":
		tx := adapters.NewToxiproxyAdapter(cfg.Target.ToxiproxyURL)
		if err := tx.SetEnabled(ctx, cfg.Target.ToxiproxyDCSProxy, false); err != nil {
			recErr = err
		} else {
			recordEv("fault_injection", "dcs_isolated", "toxiproxy", cfg.Target.ToxiproxyDCSProxy, "Isolated Patroni from etcd DCS")
			time.Sleep(6 * time.Second)
			if err := tx.SetEnabled(ctx, cfg.Target.ToxiproxyDCSProxy, true); err != nil {
				recErr = err
			} else {
				wl.MarkRecoveryWindowStart(time.Now().UTC())
				recordEv("routing_verification", "dcs_restored", "toxiproxy", cfg.Target.ToxiproxyDCSProxy, "Restored DCS proxy")
			}
		}
	}

	if recErr != nil {
		wlCancel()
		<-wlDone
		run.State = models.RunFailed
		run.Error = security.SanitizeError(recErr)
		ended := time.Now().UTC()
		run.EndedAt = &ended
		return finalizeReport(run, "failed", run.Error)
	}

	time.Sleep(1500 * time.Millisecond)
	wlCancel()
	<-wlDone

	var port int
	var inRec bool
	if err := pool.QueryRow(ctx, "SELECT inet_server_port(), pg_is_in_recovery()").Scan(&port, &inRec); err != nil || inRec {
		run.State = models.RunFailed
		run.Error = "post-recovery writer SQL check failed or routed to standby"
		ended := time.Now().UTC()
		run.EndedAt = &ended
		return finalizeReport(run, "failed", run.Error)
	}

	res := wl.ReconcileAndTestDuplicates(ctx)
	cons := verify.CheckKeyedRegisterHistory(res.Traces)

	var firstWriteMs int64
	rtoStatus := "unavailable_no_post_recovery_write"
	if res.FirstRecoveryWriteAt != nil {
		firstWriteMs = res.FirstRecoveryWriteAt.Sub(faultAt).Milliseconds()
		if firstWriteMs < 0 {
			firstWriteMs = 0
		}
		rtoStatus = "measured"
	}

	availPct := 100.0
	if res.TotalRequests > 0 {
		availPct = float64(res.ConfirmedWrites) / float64(res.TotalRequests) * 100.0
	}

	run.SQLVerified = true
	run.TotalRequests = res.TotalRequests
	run.FailedRequests = res.FailedRequests
	run.P50LatencyMs = res.P50LatencyMs
	run.P95LatencyMs = res.P95LatencyMs
	run.P99LatencyMs = res.P99LatencyMs
	run.RecoveryDurationMs = firstWriteMs
	run.HAProxyRoutedPort = port
	run.Transactions = wl.ToTransactionSummary(res)
	run.OperationTraces = res.Traces
	run.Consistency = &cons
	run.RTO = &models.RTOBreakdown{
		FirstSQLWriteMs:     firstWriteMs,
		FirstSQLWriteStatus: rtoStatus,
		TotalRTOMs:          firstWriteMs,
		RTOStatus:           rtoStatus,
		AvailabilityPct:     availPct,
		MeasurementWindow:   fmt.Sprintf("%s to %s", faultAt.Format(time.RFC3339), time.Now().UTC().Format(time.RFC3339)),
	}
	run.CleanupStatus = "healthy"
	run.State = models.RunCompleted
	ended := time.Now().UTC()
	run.EndedAt = &ended
	run.DurationMs = ended.Sub(now).Milliseconds()

	if !cons.Valid {
		run.State = models.RunFailed
		return finalizeReport(run, "failed", "consistency invariant failed")
	}
	return finalizeReport(run, "passed", "")
}

func checkPrerequisites(scenarioID string, c target.Capabilities) string {
	switch scenarioID {
	case "fc-06-replication-health", "fc-05-tx-uncertainty":
		return ""
	case "fc-02-planned-switchover":
		if !c.HasReplica || !c.HasPatroni {
			return "Not supported — required infrastructure capability is not configured (has_replica & has_patroni)"
		}
	case "fc-01-primary-crash":
		if !c.HasReplica || !c.HasPatroni || !c.HasFailoverAdapter {
			return "Not supported — required infrastructure capability is not configured (has_failover_adapter)"
		}
	case "fc-03-network-interruption", "fc-04-network-latency":
		if !c.HasToxiproxy {
			return "Not supported — required infrastructure capability is not configured (has_toxiproxy)"
		}
	case "fc-07-dcs-isolation":
		if !c.HasPatroni || !c.HasEtcd || !c.HasDCSIsolationAdapter {
			return "Not supported — required infrastructure capability is not configured (has_dcs_isolation_adapter)"
		}
	}
	return ""
}

func ensureIsolatedLabSchema(ctx context.Context, pool *pgxpool.Pool, labSchema string) error {
	safeSchema, err := target.ValidateLabSchema(labSchema)
	if err != nil {
		return err
	}
	if _, err := pool.Exec(ctx, fmt.Sprintf("CREATE SCHEMA IF NOT EXISTS %s", safeSchema)); err != nil {
		return err
	}
	_, err = pool.Exec(ctx, fmt.Sprintf(`
		CREATE TABLE IF NOT EXISTS %s.fc_workload_ops (
			operation_id UUID PRIMARY KEY,
			run_id TEXT NOT NULL,
			client_id TEXT NOT NULL,
			seq INT NOT NULL,
			payload_hash TEXT NOT NULL,
			payload TEXT NOT NULL,
			phase TEXT NOT NULL,
			served_by_port INT NOT NULL,
			created_at TIMESTAMPTZ NOT NULL DEFAULT now()
		)`, safeSchema))
	if err != nil {
		var pgErr *pgconn.PgError
		if errors.As(err, &pgErr) && pgErr.Code == "25006" {
			return fmt.Errorf("writer DSN is read-only (25006)")
		}
		return err
	}
	return nil
}

func cleanupLabRunRows(pool *pgxpool.Pool, labSchema, runID string) {
	safeSchema, err := target.ValidateLabSchema(labSchema)
	if err != nil {
		return
	}
	cCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	// Delete ONLY rows belonging to this FailoverCheck run_id inside the isolated schema
	_, _ = pool.Exec(cCtx, fmt.Sprintf("DELETE FROM %s.fc_workload_ops WHERE run_id = $1", safeSchema), runID)
	_ = uuid.Nil
}

func finalizeReport(run *models.TestRun, status, errMsg string) ExecutionResult {
	reports.ComputeRunChecksum(run)
	jsonBytes, _ := reports.GenerateJSON(run)
	htmlBytes, _ := reports.GenerateHTML(run)
	junitBytes, _ := reports.GenerateJUnitXML(run)
	sum := sha256.Sum256(jsonBytes)
	chk := hex.EncodeToString(sum[:])
	if run.ChecksumSHA256 != "" {
		chk = run.ChecksumSHA256
	}
	return ExecutionResult{
		Status:       status,
		ErrorMessage: errMsg,
		Run:          run,
		JSONReport:   jsonBytes,
		HTMLReport:   htmlBytes,
		JUnitReport:  junitBytes,
		Checksum:     chk,
	}
}
