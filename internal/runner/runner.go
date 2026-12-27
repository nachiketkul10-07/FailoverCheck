package runner

import (
	"context"
	"fmt"
	"log/slog"
	"sync"
	"time"

	"failovercheck/internal/cluster"
	"failovercheck/internal/config"
	"failovercheck/internal/models"
	"failovercheck/internal/reports"
	"failovercheck/internal/security"
	"failovercheck/internal/verify"
	"failovercheck/internal/workload"

	"github.com/google/uuid"
)

const (
	maxRetainedRuns = 25
	maxEventsPerRun = 200
)

type Orchestrator struct {
	cfg       config.Config
	mgr       *cluster.Manager
	logger    *slog.Logger
	mu        sync.Mutex
	activeID  string
	cancelFn  context.CancelFunc
	lastEnded time.Time
	runs      []*models.TestRun
	runByID   map[string]*models.TestRun
}

func NewOrchestrator(cfg config.Config, mgr *cluster.Manager, logger *slog.Logger) *Orchestrator {
	return &Orchestrator{
		cfg:     cfg,
		mgr:     mgr,
		logger:  logger,
		runByID: make(map[string]*models.TestRun),
	}
}

func (o *Orchestrator) ActiveRunID() string {
	o.mu.Lock()
	defer o.mu.Unlock()
	return o.activeID
}

func (o *Orchestrator) CooldownRemainingSec() int {
	o.mu.Lock()
	defer o.mu.Unlock()
	if o.lastEnded.IsZero() {
		return 0
	}
	rem := time.Duration(o.cfg.CooldownSeconds)*time.Second - time.Since(o.lastEnded)
	if rem <= 0 {
		return 0
	}
	return int(rem.Seconds()) + 1
}

func (o *Orchestrator) StartRun(req models.RunRequest) (*models.TestRun, int, string, string) {
	sc, ok := FindScenario(req.ScenarioID)
	if !ok {
		return nil, 400, "invalid_scenario", "Scenario ID is not in the server allowlist"
	}

	opts := validateOptions(sc, req.Options)

	// Atomic lifecycle lock shared with recovery and timing updates
	if !o.mgr.TryLockLifecycle() {
		return nil, 409, "lifecycle_busy", "Another experiment, recovery, or timing operation holds the cluster lifecycle lock"
	}

	st, reason := o.mgr.State()
	if st != models.ClusterReady {
		o.mgr.UnlockLifecycle()
		return nil, 503, "cluster_not_ready", fmt.Sprintf("Cluster is %s: %s", st, reason)
	}

	mem := o.mgr.Supervisor().ReadMemoryMetrics()
	if mem.LimitBytes > 0 && mem.HeadroomMB < float64(o.cfg.MinMemoryHeadroomMB) {
		o.mgr.UnlockLifecycle()
		return nil, 503, "insufficient_headroom", fmt.Sprintf("Memory headroom %.1f MB is below minimum %d MB", mem.HeadroomMB, o.cfg.MinMemoryHeadroomMB)
	}

	o.mu.Lock()
	if o.activeID != "" {
		o.mu.Unlock()
		o.mgr.UnlockLifecycle()
		return nil, 409, "run_in_progress", "Another failover test is already executing; only one global run is permitted"
	}
	if !o.lastEnded.IsZero() {
		rem := time.Duration(o.cfg.CooldownSeconds)*time.Second - time.Since(o.lastEnded)
		if rem > 0 {
			o.mu.Unlock()
			o.mgr.UnlockLifecycle()
			return nil, 429, "cooldown_active", fmt.Sprintf("Cooldown active; please wait %d seconds before starting another run", int(rem.Seconds())+1)
		}
	}

	runCtx, cancel := context.WithTimeout(context.Background(), time.Duration(o.cfg.MaxRunDurationSeconds)*time.Second)
	run := &models.TestRun{
		SchemaVersion: "2.0.0",
		ID:            uuid.NewString(),
		BootID:        o.cfg.BootID,
		ScenarioID:    sc.ID,
		ScenarioCode:  sc.Code,
		ScenarioTitle: sc.Title,
		State:         models.RunAccepted,
		StartedAt:     time.Now().UTC(),
		Options:       opts,
		CleanupStatus: "pending",
		Events:        make([]models.RunEvent, 0, 32),
	}

	o.activeID = run.ID
	o.cancelFn = cancel
	o.runs = append([]*models.TestRun{run}, o.runs...)
	o.runByID[run.ID] = run
	if len(o.runs) > maxRetainedRuns {
		evicted := o.runs[len(o.runs)-1]
		delete(o.runByID, evicted.ID)
		o.runs = o.runs[:maxRetainedRuns]
	}
	o.mu.Unlock()

	o.mgr.SetState(models.ClusterRunning, fmt.Sprintf("Executing %s (%s)", sc.Code, sc.Title))
	o.emit(run, models.RunAccepted, "run_accepted", "orchestrator", "", fmt.Sprintf("Accepted %s (%s)", sc.Code, sc.Title), map[string]string{
		"concurrency":  fmt.Sprintf("%d", opts.Concurrency),
		"duration_sec": fmt.Sprintf("%d", opts.DurationSec),
	})

	go o.execute(runCtx, run, sc)
	return o.cloneRun(run), 202, "", ""
}

func (o *Orchestrator) CancelRun(runID string) (bool, string) {
	o.mu.Lock()
	defer o.mu.Unlock()
	if o.activeID == "" || o.activeID != runID {
		return false, "Run is not currently active"
	}
	run := o.runByID[runID]
	if run == nil {
		return false, "Run not found"
	}
	if run.State == models.RunRejoin || run.State == models.RunCleanup {
		return false, "Cannot cancel during rejoin/cleanup phase"
	}
	if o.cancelFn != nil {
		o.cancelFn()
	}
	return true, "Cancellation requested"
}

func (o *Orchestrator) GetRun(runID string) (*models.TestRun, bool) {
	o.mu.Lock()
	defer o.mu.Unlock()
	r, ok := o.runByID[runID]
	if !ok || r.BootID != o.cfg.BootID {
		return nil, false
	}
	return o.cloneRun(r), true
}

func (o *Orchestrator) ListRuns() []models.TestRun {
	o.mu.Lock()
	defer o.mu.Unlock()
	out := make([]models.TestRun, 0, len(o.runs))
	for _, r := range o.runs {
		out = append(out, *o.cloneRun(r))
	}
	return out
}

func (o *Orchestrator) Metrics() models.MetricsSummary {
	o.mu.Lock()
	defer o.mu.Unlock()

	m := models.MetricsSummary{
		BootID:     o.cfg.BootID,
		TotalRuns:  len(o.runs),
		RecentRuns: make([]models.TestRun, 0, len(o.runs)),
	}

	var recSum int64
	var recCount int
	var reqTotal, reqFailed int

	for _, r := range o.runs {
		m.RecentRuns = append(m.RecentRuns, *o.cloneRun(r))
		switch r.State {
		case models.RunCompleted:
			m.CompletedRuns++
		case models.RunFailed:
			m.FailedRuns++
		case models.RunCancelled:
			m.CancelledRuns++
		}
		if r.RecoveryDurationMs > 0 {
			recSum += r.RecoveryDurationMs
			recCount++
			if m.LatestRecoveryMs == nil {
				v := r.RecoveryDurationMs
				m.LatestRecoveryMs = &v
			}
		}
		reqTotal += r.TotalRequests
		reqFailed += r.FailedRequests
	}

	finished := m.CompletedRuns + m.FailedRuns
	if finished > 0 {
		rate := float64(m.CompletedRuns) / float64(finished) * 100.0
		m.SuccessRatePct = &rate
	}
	if recCount > 0 {
		avg := float64(recSum) / float64(recCount)
		m.AvgRecoveryMs = &avg
	}
	if reqTotal > 0 {
		errRate := float64(reqFailed) / float64(reqTotal) * 100.0
		m.RequestErrorRatePct = &errRate
	}
	return m
}

type stageTimings struct {
	faultAt           time.Time
	detectionMs       int64
	electionMs        int64
	electionVerified  bool
	promotionMs       int64
	promotionVerified bool
	haproxyMs         int64
	haproxyVerified   bool
	firstReadMs       int64
	firstReadVerified bool
	rejoinMs          int64
	leaseOrFenced     bool
}

func (o *Orchestrator) execute(ctx context.Context, run *models.TestRun, sc models.Scenario) {
	// lifecycleMu was acquired by StartRun
	defer o.mgr.UnlockLifecycle()

	sup := o.mgr.Supervisor()
	defer func() {
		cleanCtx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
		_ = sup.ClearToxics(cleanCtx)
		_ = sup.EnableToxiproxy(cleanCtx)
		_ = sup.EnableDCSProxy(cleanCtx)
		cancel()

		o.mu.Lock()
		now := time.Now().UTC()
		run.EndedAt = &now
		run.DurationMs = now.Sub(run.StartedAt).Milliseconds()
		run.ChecksumSHA256 = reports.ComputeRunChecksum(run)
		o.activeID = ""
		o.cancelFn = nil
		o.lastEnded = time.Now()
		o.mu.Unlock()

		st, _ := o.mgr.State()
		if st == models.ClusterRunning {
			o.mgr.SetState(models.ClusterReady, "Cluster healthy and ready for next test")
		}
	}()

	// 1. Preflight
	o.setState(run, models.RunPreflight)
	topoBefore := sup.CurrentTopology(ctx)
	timingSnap, _ := sup.ReadPatroniTiming(ctx)
	memSnap := sup.ReadMemoryMetrics()

	o.mu.Lock()
	run.TopologyBefore = &topoBefore
	run.TimingSnapshot = timingSnap
	run.ResourceSnapshot = &memSnap
	o.mu.Unlock()

	origLeader, origReplica, err := identifyRoles(topoBefore)
	if err != nil {
		o.failRun(run, "preflight_failed", err)
		return
	}
	if !topoBefore.Replication.Healthy {
		o.failRun(run, "preflight_failed", fmt.Errorf("streaming replication is not healthy before test (%s)", topoBefore.Replication.State))
		return
	}
	o.mu.Lock()
	run.OriginalLeader = origLeader
	run.ReplicaNode = origReplica
	o.mu.Unlock()
	o.emit(run, models.RunPreflight, "preflight_verified", "patroni", origLeader, fmt.Sprintf("Verified leader=%s, replica=%s, replication=%s, LSN=%s", origLeader, origReplica, topoBefore.Replication.State, topoBefore.Replication.SentLSN), nil)

	// 2. Baseline workload
	o.setState(run, models.RunBaseline)
	pool := o.mgr.Pool()
	if pool == nil {
		o.failRun(run, "pool_unavailable", fmt.Errorf("application pgxpool is not initialized"))
		return
	}

	wl, err := workload.NewRunnerInSchema(pool, run.ID, "failovercheck_lab")
	if err != nil {
		o.failRun(run, "invalid_lab_schema", err)
		return
	}
	defer func() {
		cCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_, _ = pool.Exec(cCtx, "DELETE FROM failovercheck_lab.fc_workload_ops WHERE run_id = $1", run.ID)
	}()
	wl.SetPhase(models.RunBaseline)
	wlCtx, wlCancel := context.WithCancel(ctx)
	wlDone := make(chan struct{})
	go func() {
		defer close(wlDone)
		wl.Run(wlCtx, run.Options.Concurrency)
	}()

	o.emit(run, models.RunBaseline, "workload_started", "pgxpool", origLeader, fmt.Sprintf("Started bounded workload (%d workers)", run.Options.Concurrency), nil)
	if !sleepCtx(ctx, 2*time.Second) {
		wlCancel()
		<-wlDone
		o.cancelRunCleanup(run)
		return
	}

	// 3. Fault Injection + Scenario Execution
	wl.SetPhase(models.RunFaultInjection)
	var st stageTimings

	switch sc.ID {
	case "fc-01-primary-crash":
		st, err = o.runPrimaryCrash(ctx, run, wl, origLeader, origReplica)
	case "fc-02-planned-switchover":
		st, err = o.runPlannedSwitchover(ctx, run, wl, origLeader, origReplica, topoBefore.Replication.LagBytes)
	case "fc-03-network-interruption", "fc-05-tx-uncertainty":
		st, err = o.runNetworkInterruption(ctx, run, wl)
	case "fc-04-network-latency":
		st, err = o.runNetworkLatency(ctx, run, wl)
	case "fc-06-replication-health":
		st.faultAt = time.Now().UTC()
		wl.MarkFaultInjected(st.faultAt)
		wl.MarkRecoveryWindowStart(st.faultAt)
		o.setState(run, models.RunRecoveryVerification)
		wl.SetPhase(models.RunRecoveryVerification)
		o.emit(run, models.RunRecoveryVerification, "replication_sampled", "postgresql", origLeader, "Observing streaming WAL replication and reader/writer routing", nil)
		sleepCtx(ctx, time.Duration(run.Options.DurationSec-2)*time.Second)
	case "fc-07-dcs-isolation":
		st, err = o.runDCSIsolation(ctx, run, wl, origLeader, origReplica)
	}

	if err != nil {
		wlCancel()
		<-wlDone
		o.failRun(run, "scenario_failed", err)
		return
	}

	wl.SetPhase(models.RunRecoveryVerification)
	sleepCtx(ctx, 2*time.Second)
	wlCancel()
	<-wlDone

	// 4. Recovery & Multi-Source SQL / Routing Verification
	o.setState(run, models.RunRecoveryVerification)
	var servedPort int
	var inRec bool
	if err := pool.QueryRow(ctx, "SELECT inet_server_port(), pg_is_in_recovery()").Scan(&servedPort, &inRec); err != nil {
		o.failRun(run, "sql_verification_failed", fmt.Errorf("post-recovery SQL check failed: %w", err))
		return
	}
	if inRec {
		o.failRun(run, "sql_verification_failed", fmt.Errorf("HAProxy writer endpoint :%d routed to a standby in recovery", servedPort))
		return
	}
	if !st.firstReadVerified && !st.faultAt.IsZero() {
		st.firstReadMs = time.Since(st.faultAt).Milliseconds()
		st.firstReadVerified = true
	}

	// Enforce reader (:6433) verification (only SQLSTATE 25006 passes)
	readerPort, readerRO, readerErr := o.mgr.VerifyReaderReadOnly(ctx)
	if readerErr != nil || !readerRO {
		o.failRun(run, "reader_verification_failed", fmt.Errorf("standby reader verification failed: %v", readerErr))
		return
	}
	poolMetrics := o.mgr.PoolMetrics(ctx)
	poolMetrics.ReaderWriteRejected = readerRO
	poolMetrics.ReaderPort = readerPort
	poolMetrics.ReaderHealthy = true

	// Probe both PostgreSQL ports directly to verify at-most-one writable primary & standby write rejection
	_, wA, errA := sup.ProbeNodeWritable(ctx, 5432)
	_, wB, errB := sup.ProbeNodeWritable(ctx, 5433)
	writableCount := 0
	if errA == nil && wA {
		writableCount++
	}
	if errB == nil && wB {
		writableCount++
	}

	topoAfter := sup.CurrentTopology(ctx)
	standbyPort := 5433
	if topoAfter.PostgresA.Role == "replica" {
		standbyPort = 5432
	}
	demotedRejected, demoteErr := sup.ProbeNodeWriteRejected(ctx, standbyPort)
	demotedTested := (demoteErr == nil)

	res := wl.ReconcileAndTestDuplicates(ctx)
	firstWriteMs, rtoBreakdown := computeRTOBreakdown(st, res, time.Now().UTC())

	consistency := verify.CheckKeyedRegisterHistory(res.Traces)

	rpoStatus := "time_based_rpo_unavailable"
	if res.AcknowledgedLost > 0 {
		rpoStatus = "acknowledged_write_loss_observed"
	} else if res.AcknowledgedRecovered > 0 {
		rpoStatus = "zero_acknowledged_loss_observed_time_rpo_unavailable"
	}

	o.mu.Lock()
	run.TotalRequests = res.TotalRequests
	run.FailedRequests = res.FailedRequests
	run.P50LatencyMs = res.P50LatencyMs
	run.P95LatencyMs = res.P95LatencyMs
	run.P99LatencyMs = res.P99LatencyMs
	run.RecoveryDurationMs = firstWriteMs
	run.HAProxyRoutedPort = servedPort
	run.SQLVerified = true
	run.Transactions = wl.ToTransactionSummary(res)
	run.OperationTraces = res.Traces
	run.PoolMetrics = &poolMetrics
	run.TopologyAfter = &topoAfter
	run.Consistency = &consistency
	if topoAfter.Replication.Healthy {
		run.CleanupStatus = "healthy"
	} else {
		run.CleanupStatus = "degraded"
	}
	run.RTO = rtoBreakdown
	run.RPO = &models.RPOAnalysis{
		ReplicationMode:             "asynchronous WAL streaming",
		AcknowledgedWritesLost:      res.AcknowledgedLost,
		AcknowledgedWritesRecovered: res.AcknowledgedRecovered,
		UncertainReconciledCommit:   res.UncertainCommitted,
		UncertainReconciledAbsent:   res.UncertainRolledBack,
		EstimatedRPOMs:              nil,
		EstimatedRPOStatus:          rpoStatus,
		Note:                        "Asynchronous replication can lose acknowledged writes if the primary crashes before WAL reaches the standby. Observed write-survival counts are reported separately; time-based estimated_rpo_ms is omitted because continuous WAL byte-time lag is not tracked.",
	}

	// Evaluate invariants BEFORE setting completed
	run.Invariants = verify.EvaluateSafetyInvariants(verify.InvariantInput{
		Run:                    run,
		WritableCountPost:      writableCount,
		WritableCountProbeOK:   errA == nil && errB == nil,
		DemotedWriteRejected:   demotedRejected,
		DemotedNodeTested:      demotedTested,
		HAProxyRoutedToReplica: inRec,
		LeaseExpiredOrFenced:   st.leaseOrFenced,
		ReaderVerified:         poolMetrics.ReaderHealthy && poolMetrics.ReaderWriteRejected,
	})
	allInvsPass := true
	for _, inv := range run.Invariants {
		if inv.ID != "INV-8" && !inv.Passed {
			allInvsPass = false
			break
		}
	}
	o.mu.Unlock()

	if !allInvsPass || !consistency.Valid {
		o.failRun(run, "safety_invariant_failed", fmt.Errorf("safety invariant or consistency check failed"))
		return
	}

	o.emit(run, models.RunRecoveryVerification, "sql_verified", "haproxy", run.PromotedLeader, fmt.Sprintf("Verified SQL write on :%d, reader :%d (25006=%v), confirmed=%d, failed=%d, dup_blocked=%d", servedPort, poolMetrics.ReaderPort, readerRO, res.ConfirmedWrites, res.FailedRequests, res.DuplicateBlockedCount), nil)

	o.setState(run, models.RunCompleted)
	// Re-evaluate INV-8 now that State == completed
	o.mu.Lock()
	run.Invariants = verify.EvaluateSafetyInvariants(verify.InvariantInput{
		Run:                    run,
		WritableCountPost:      writableCount,
		WritableCountProbeOK:   errA == nil && errB == nil,
		DemotedWriteRejected:   demotedRejected,
		DemotedNodeTested:      demotedTested,
		HAProxyRoutedToReplica: inRec,
		LeaseExpiredOrFenced:   st.leaseOrFenced,
		ReaderVerified:         poolMetrics.ReaderHealthy && poolMetrics.ReaderWriteRejected,
	})
	o.mu.Unlock()

	rtoLabel := fmt.Sprintf("%dms", firstWriteMs)
	if rtoBreakdown.RTOStatus != "measured" {
		rtoLabel = rtoBreakdown.RTOStatus
	}
	o.emit(run, models.RunCompleted, "run_completed", "orchestrator", "", fmt.Sprintf("Scenario %s completed; RTO=%s, availability=%.1f%%, invariants=%d/8", sc.Code, rtoLabel, rtoBreakdown.AvailabilityPct, countPassed(run.Invariants)), nil)
}

func countPassed(invs []models.SafetyInvariantResult) int {
	n := 0
	for _, i := range invs {
		if i.Passed {
			n++
		}
	}
	return n
}

func (o *Orchestrator) runPrimaryCrash(ctx context.Context, run *models.TestRun, wl *workload.Runner, origLeader, origReplica string) (stageTimings, error) {
	var st stageTimings
	sup := o.mgr.Supervisor()
	o.setState(run, models.RunFaultInjection)
	if err := sup.KillPrimaryProcessGroup(origLeader); err != nil {
		return st, err
	}
	st.faultAt = time.Now().UTC()
	wl.MarkFaultInjected(st.faultAt)
	o.emit(run, models.RunFaultInjection, "primary_killed", "s6", origLeader, fmt.Sprintf("Terminated primary process group %s (SIGKILL) with auto-restart suppressed", origLeader), nil)

	// Confirm old leader is down/fenced before promotion
	_, oldPg := sup.CheckPatroni(ctx, origLeader)
	oldFenced := oldPg.Status != "healthy" || oldPg.Role != "primary"

	o.setState(run, models.RunElection)
	wl.SetPhase(models.RunElection)
	o.emit(run, models.RunElection, "election_started", "etcd", origReplica, "Waiting for etcd leader lease expiry and Patroni election", nil)

	deadline := time.Now().Add(30 * time.Second)
	promoted := false
	for time.Now().Before(deadline) {
		if ctx.Err() != nil {
			return st, ctx.Err()
		}
		_, pg := sup.CheckPatroni(ctx, origReplica)
		if pg.Status == "healthy" && pg.Role == "primary" {
			promoted = true
			break
		}
		sleepCtx(ctx, 300*time.Millisecond)
	}
	if !promoted {
		return st, fmt.Errorf("replica %s did not promote within 30s", origReplica)
	}

	st.promotionMs = time.Since(st.faultAt).Milliseconds()
	st.promotionVerified = true
	st.leaseOrFenced = oldFenced

	o.mu.Lock()
	run.PromotedLeader = origReplica
	run.ElectionDurationMs = st.promotionMs
	o.mu.Unlock()

	o.setState(run, models.RunPromotion)
	o.emit(run, models.RunPromotion, "replica_promoted", "patroni", origReplica, fmt.Sprintf("Patroni promoted %s to primary in %dms", origReplica, st.promotionMs), nil)

	o.setState(run, models.RunRoutingVerification)
	haVerified := false
	haDeadline := time.Now().Add(10 * time.Second)
	for time.Now().Before(haDeadline) {
		if stats, err := sup.QueryHAProxyPrimaryStats(ctx); err == nil {
			if stats[origReplica].Status == "UP" && stats[origLeader].Status != "UP" {
				st.haproxyMs = time.Since(st.faultAt).Milliseconds()
				st.haproxyVerified = true
				haVerified = true
				break
			}
		}
		sleepCtx(ctx, 250*time.Millisecond)
	}
	if !haVerified {
		return st, fmt.Errorf("HAProxy writer routing did not switch to %s within 10s", origReplica)
	}
	o.emit(run, models.RunRoutingVerification, "haproxy_verified", "haproxy", origReplica, fmt.Sprintf("HAProxy routed primary traffic to %s (%dms)", origReplica, st.haproxyMs), nil)

	// Measure first SQL read through pgxpool right after HAProxy routing recovers (before rejoin)
	if pool := o.mgr.Pool(); pool != nil {
		var p int
		var r bool
		if err := pool.QueryRow(ctx, "SELECT inet_server_port(), pg_is_in_recovery()").Scan(&p, &r); err == nil && !r {
			st.firstReadMs = time.Since(st.faultAt).Milliseconds()
			st.firstReadVerified = true
			wl.MarkRecoveryWindowStart(time.Now().UTC())
		}
	}

	o.setState(run, models.RunRejoin)
	wl.SetPhase(models.RunRejoin)
	rejoinStart := time.Now()
	svc := "patroni-a"
	if origLeader == "pg-b" {
		svc = "patroni-b"
	}
	if err := sup.StartService(svc); err != nil {
		return st, fmt.Errorf("restart %s for rejoin: %w", svc, err)
	}
	rejoinDeadline := time.Now().Add(35 * time.Second)
	rejoined := false
	for time.Now().Before(rejoinDeadline) {
		if ctx.Err() != nil {
			return st, ctx.Err()
		}
		topo := sup.CurrentTopology(ctx)
		oldNode := topo.PostgresA
		if origLeader == "pg-b" {
			oldNode = topo.PostgresB
		}
		if oldNode.Status == "healthy" && oldNode.Role == "replica" && topo.Replication.Healthy {
			rejoined = true
			break
		}
		sleepCtx(ctx, 500*time.Millisecond)
	}
	if !rejoined {
		return st, fmt.Errorf("old primary %s did not rejoin as streaming replica within 35s", origLeader)
	}
	st.rejoinMs = time.Since(rejoinStart).Milliseconds()
	o.emit(run, models.RunRejoin, "rejoin_verified", "patroni", origLeader, fmt.Sprintf("Old primary %s safely rejoined as streaming replica in %dms", origLeader, st.rejoinMs), nil)
	return st, nil
}

func (o *Orchestrator) runPlannedSwitchover(ctx context.Context, run *models.TestRun, wl *workload.Runner, origLeader, origReplica string, lagBytes int64) (stageTimings, error) {
	var st stageTimings
	sup := o.mgr.Supervisor()
	if lagBytes > 1048576 {
		return st, fmt.Errorf("replication lag %d bytes exceeds switchover limit", lagBytes)
	}

	o.setState(run, models.RunFaultInjection)
	beforeStats, err := sup.QueryHAProxyPrimaryStats(ctx)
	if err != nil {
		return st, fmt.Errorf("failed to read HAProxy stats before draining: %w", err)
	}
	beforeStat, ok := beforeStats[origLeader]
	if !ok {
		return st, fmt.Errorf("HAProxy stats missing backend %s before draining", origLeader)
	}
	wl.PauseWrites()

	// Deterministically wait for every previously admitted in-flight SQL query to finish;
	// if any operation remains in flight when the drain deadline expires, abort safely
	// without resetting the pool or triggering switchover.
	drainWaitCtx, cancelDrainWait := context.WithTimeout(ctx, 3*time.Second)
	drainErr := wl.WaitDrained(drainWaitCtx)
	cancelDrainWait()
	if drainErr != nil || wl.InFlight() != 0 {
		wl.ResumeWrites()
		return st, fmt.Errorf("in-flight workload operations did not drain before switchover (in_flight=%d): %w", wl.InFlight(), drainErr)
	}
	if pool := o.mgr.Pool(); pool != nil {
		pool.Reset()
	}

	drained := false
	drainDeadline := time.Now().Add(5 * time.Second)
	var finalScur int
	for time.Now().Before(drainDeadline) {
		stats, err := sup.QueryHAProxyPrimaryStats(ctx)
		if err == nil {
			if s, exists := stats[origLeader]; exists {
				finalScur = s.ActiveConns
				if finalScur == 0 {
					drained = true
					break
				}
			}
		}
		sleepCtx(ctx, 200*time.Millisecond)
	}
	if !drained {
		wl.ResumeWrites()
		return st, fmt.Errorf("HAProxy connections on %s did not drain within 5s (scur=%d)", origLeader, finalScur)
	}
	o.emit(run, models.RunFaultInjection, "drain_completed", "haproxy", origLeader, fmt.Sprintf("Drained new writes on %s (initial_scur=%d -> final_scur=%d, drained=%v)", origLeader, beforeStat.ActiveConns, finalScur, drained), nil)

	st.faultAt = time.Now().UTC()
	wl.MarkFaultInjected(st.faultAt)
	if err := sup.TriggerSwitchover(ctx, origLeader, origReplica); err != nil {
		wl.ResumeWrites()
		return st, err
	}
	o.emit(run, models.RunFaultInjection, "switchover_triggered", "patroni", origLeader, fmt.Sprintf("Triggered planned Patroni switchover %s -> %s", origLeader, origReplica), nil)

	o.setState(run, models.RunPromotion)
	wl.SetPhase(models.RunPromotion)
	deadline := time.Now().Add(25 * time.Second)
	for time.Now().Before(deadline) {
		topo := sup.CurrentTopology(ctx)
		newLeader, _, err := identifyRoles(topo)
		if err == nil && newLeader == origReplica && topo.Replication.Healthy {
			st.promotionMs = time.Since(st.faultAt).Milliseconds()
			st.promotionVerified = true

			// Verify HAProxy writer routing switched to origReplica and SQL writer endpoint is reachable
			haVerified := false
			haDeadline := time.Now().Add(10 * time.Second)
			for time.Now().Before(haDeadline) {
				if stats, err := sup.QueryHAProxyPrimaryStats(ctx); err == nil {
					if stats[origReplica].Status == "UP" && stats[origLeader].Status != "UP" {
						st.haproxyMs = time.Since(st.faultAt).Milliseconds()
						st.haproxyVerified = true
						haVerified = true
						break
					}
				}
				sleepCtx(ctx, 200*time.Millisecond)
			}
			if !haVerified {
				wl.ResumeWrites()
				return st, fmt.Errorf("HAProxy writer routing did not switch to %s after switchover", origReplica)
			}

			sqlReady := false
			if pool := o.mgr.Pool(); pool != nil {
				pool.Reset()
				sqlDeadline := time.Now().Add(10 * time.Second)
				for time.Now().Before(sqlDeadline) {
					var p int
					var inRec bool
					if err := pool.QueryRow(ctx, "SELECT inet_server_port(), pg_is_in_recovery()").Scan(&p, &inRec); err == nil && !inRec {
						st.firstReadMs = time.Since(st.faultAt).Milliseconds()
						st.firstReadVerified = true
						sqlReady = true
						break
					}
					sleepCtx(ctx, 200*time.Millisecond)
				}
			}
			if !sqlReady {
				wl.ResumeWrites()
				return st, fmt.Errorf("SQL writer connectivity to %s not verified after switchover", origReplica)
			}

			wl.MarkRecoveryWindowStart(time.Now().UTC())
			wl.ResumeWrites()
			st.leaseOrFenced = true
			o.mu.Lock()
			run.PromotedLeader = origReplica
			run.ElectionDurationMs = st.promotionMs
			o.mu.Unlock()
			o.emit(run, models.RunPromotion, "switchover_completed", "patroni", origReplica, fmt.Sprintf("Switched primary to %s in %dms with streaming replica %s (HAProxy & SQL verified)", origReplica, st.promotionMs, origLeader), nil)
			return st, nil
		}
		sleepCtx(ctx, 300*time.Millisecond)
	}
	wl.ResumeWrites()
	return st, fmt.Errorf("planned switchover to %s did not complete within 25s", origReplica)
}

func (o *Orchestrator) runNetworkInterruption(ctx context.Context, run *models.TestRun, wl *workload.Runner) (stageTimings, error) {
	var st stageTimings
	sup := o.mgr.Supervisor()
	o.setState(run, models.RunFaultInjection)
	if err := sup.DisableToxiproxy(ctx); err != nil {
		return st, err
	}
	st.faultAt = time.Now().UTC()
	wl.MarkFaultInjected(st.faultAt)
	o.emit(run, models.RunFaultInjection, "toxiproxy_disabled", "toxiproxy", "", "Disabled Toxiproxy :15432 to sever active TCP connections", nil)
	sleepCtx(ctx, 3*time.Second)

	o.setState(run, models.RunRoutingVerification)
	wl.SetPhase(models.RunRoutingVerification)
	if err := sup.EnableToxiproxy(ctx); err != nil {
		return st, err
	}
	wl.MarkRecoveryWindowStart(time.Now().UTC())
	st.haproxyMs = time.Since(st.faultAt).Milliseconds()
	st.haproxyVerified = true
	o.emit(run, models.RunRoutingVerification, "toxiproxy_enabled", "toxiproxy", "", "Re-enabled Toxiproxy :15432; observing pgxpool reconnection", nil)
	return st, nil
}

func (o *Orchestrator) runNetworkLatency(ctx context.Context, run *models.TestRun, wl *workload.Runner) (stageTimings, error) {
	var st stageTimings
	sup := o.mgr.Supervisor()
	lat := run.Options.LatencyMs
	if lat <= 0 {
		lat = 350
	}
	o.setState(run, models.RunFaultInjection)
	if err := sup.AddLatencyToxic(ctx, lat); err != nil {
		return st, err
	}
	st.faultAt = time.Now().UTC()
	wl.MarkFaultInjected(st.faultAt)
	o.emit(run, models.RunFaultInjection, "latency_injected", "toxiproxy", "", fmt.Sprintf("Injected %dms downstream latency via Toxiproxy", lat), nil)
	sleepCtx(ctx, time.Duration(run.Options.DurationSec-4)*time.Second)

	o.setState(run, models.RunRoutingVerification)
	wl.SetPhase(models.RunRoutingVerification)
	_ = sup.ClearToxics(ctx)
	wl.MarkRecoveryWindowStart(time.Now().UTC())
	st.haproxyMs = time.Since(st.faultAt).Milliseconds()
	st.haproxyVerified = true
	o.emit(run, models.RunRoutingVerification, "latency_cleared", "toxiproxy", "", "Cleared Toxiproxy latency toxic", nil)
	return st, nil
}

func (o *Orchestrator) runDCSIsolation(ctx context.Context, run *models.TestRun, wl *workload.Runner, origLeader, origReplica string) (stageTimings, error) {
	var st stageTimings
	sup := o.mgr.Supervisor()
	o.setState(run, models.RunFaultInjection)
	if err := sup.DisableDCSProxy(ctx); err != nil {
		return st, err
	}
	st.faultAt = time.Now().UTC()
	wl.MarkFaultInjected(st.faultAt)
	o.emit(run, models.RunFaultInjection, "dcs_isolated", "toxiproxy-dcs", origLeader, "Disabled Toxiproxy DCS proxy (:12379 -> :2379); Patroni cannot renew etcd leader lock", nil)

	leaderPort := 5432
	repPort := 5433
	if origLeader == "pg-b" {
		leaderPort = 5433
		repPort = 5432
	}

	// Poll up to 16s for actual Patroni self-fencing (leader demotes to read-only)
	selfFenced := false
	var lastProbeErr error
	fenceDeadline := time.Now().Add(16 * time.Second)
	for time.Now().Before(fenceDeadline) {
		inRec, writable, err := sup.ProbeNodeWritable(ctx, leaderPort)
		if err != nil {
			lastProbeErr = err
		} else if inRec && !writable {
			selfFenced = true
			st.detectionMs = time.Since(st.faultAt).Milliseconds()
			break
		}
		sleepCtx(ctx, 500*time.Millisecond)
	}
	if !selfFenced {
		_ = sup.EnableDCSProxy(ctx)
		if lastProbeErr != nil {
			return st, fmt.Errorf("DCS self-fencing probe failed on %s (:%d): %w", origLeader, leaderPort, lastProbeErr)
		}
		return st, fmt.Errorf("self-fencing NOT observed: %s (:%d) remained writable during DCS isolation", origLeader, leaderPort)
	}

	// Also verify replica did NOT promote during DCS isolation (fail on any probe error)
	_, repWritable, repErr := sup.ProbeNodeWritable(ctx, repPort)
	if repErr != nil {
		_ = sup.EnableDCSProxy(ctx)
		return st, fmt.Errorf("standby probe failed during DCS isolation on %s (:%d): %w", origReplica, repPort, repErr)
	}
	if repWritable {
		_ = sup.EnableDCSProxy(ctx)
		return st, fmt.Errorf("safety violation: replica %s (:%d) became writable during DCS isolation", origReplica, repPort)
	}

	st.leaseOrFenced = true
	o.emit(run, models.RunElection, "self_fencing_observed", "patroni", origLeader, fmt.Sprintf("Confirmed self-fencing in %dms: %s (:%d) demoted to read-only and %s remained non-writable", st.detectionMs, origLeader, leaderPort, origReplica), nil)

	o.setState(run, models.RunRoutingVerification)
	wl.SetPhase(models.RunRoutingVerification)
	if err := sup.EnableDCSProxy(ctx); err != nil {
		return st, err
	}
	o.emit(run, models.RunRoutingVerification, "dcs_restored", "toxiproxy-dcs", origLeader, "Restored Toxiproxy DCS proxy (:12379); waiting for cluster and writer recovery", nil)

	deadline := time.Now().Add(25 * time.Second)
	for time.Now().Before(deadline) {
		topo := sup.CurrentTopology(ctx)
		if leader, _, err := identifyRoles(topo); err == nil && topo.Replication.Healthy {
			st.haproxyMs = time.Since(st.faultAt).Milliseconds()
			st.haproxyVerified = true

			// Verify writer SQL endpoint is writable (!pg_is_in_recovery()) before starting RTO recovery window
			if pool := o.mgr.Pool(); pool != nil {
				var p int
				var inRec bool
				if err := pool.QueryRow(ctx, "SELECT inet_server_port(), pg_is_in_recovery()").Scan(&p, &inRec); err == nil && !inRec {
					st.firstReadMs = time.Since(st.faultAt).Milliseconds()
					st.firstReadVerified = true
					wl.MarkRecoveryWindowStart(time.Now().UTC())
					o.mu.Lock()
					run.PromotedLeader = leader
					o.mu.Unlock()
					return st, nil
				}
			}
		}
		sleepCtx(ctx, 500*time.Millisecond)
	}
	return st, fmt.Errorf("cluster and writer endpoint did not recover within 25s after DCS restoration")
}

func identifyRoles(topo models.ClusterTopology) (leader string, replica string, err error) {
	if topo.PostgresA.Status == "healthy" && topo.PostgresA.Role == "primary" &&
		topo.PostgresB.Status == "healthy" && topo.PostgresB.Role == "replica" {
		return "pg-a", "pg-b", nil
	}
	if topo.PostgresB.Status == "healthy" && topo.PostgresB.Role == "primary" &&
		topo.PostgresA.Status == "healthy" && topo.PostgresA.Role == "replica" {
		return "pg-b", "pg-a", nil
	}
	return "", "", fmt.Errorf("cluster does not have one healthy primary and one healthy replica (pg-a=%s/%s, pg-b=%s/%s)",
		topo.PostgresA.Status, topo.PostgresA.Role, topo.PostgresB.Status, topo.PostgresB.Role)
}

func validateOptions(sc models.Scenario, in models.ScenarioOptions) models.ScenarioOptions {
	out := sc.DefaultOptions
	if in.Concurrency >= sc.Limits.MinConcurrency && in.Concurrency <= sc.Limits.MaxConcurrency {
		out.Concurrency = in.Concurrency
	}
	if in.DurationSec >= sc.Limits.MinDurationSec && in.DurationSec <= sc.Limits.MaxDurationSec {
		out.DurationSec = in.DurationSec
	}
	if sc.SupportsLatency && in.LatencyMs >= sc.Limits.MinLatencyMs && in.LatencyMs <= sc.Limits.MaxLatencyMs {
		out.LatencyMs = in.LatencyMs
	}
	return out
}

func (o *Orchestrator) setState(run *models.TestRun, st models.RunState) {
	o.mu.Lock()
	defer o.mu.Unlock()
	run.State = st
}

func (o *Orchestrator) emit(run *models.TestRun, phase models.RunState, typ, component, nodeID, msg string, details map[string]string) {
	o.mu.Lock()
	defer o.mu.Unlock()
	if len(run.Events) >= maxEventsPerRun {
		return
	}
	now := time.Now().UTC()
	run.Events = append(run.Events, models.RunEvent{
		RunID:     run.ID,
		Sequence:  len(run.Events) + 1,
		Timestamp: now,
		ElapsedMs: now.Sub(run.StartedAt).Milliseconds(),
		Phase:     phase,
		Type:      typ,
		Component: component,
		NodeID:    nodeID,
		Message:   msg,
		Details:   details,
	})
}

func (o *Orchestrator) failRun(run *models.TestRun, typ string, err error) {
	san := security.SanitizeError(err)
	o.mu.Lock()
	run.State = models.RunFailed
	run.Error = san
	run.CleanupStatus = "needs_recovery"
	o.mu.Unlock()
	o.emit(run, models.RunFailed, typ, "orchestrator", "", san, nil)
	o.mgr.SetState(models.ClusterDegraded, "Last run failed: "+san)
}

func (o *Orchestrator) cancelRunCleanup(run *models.TestRun) {
	o.mu.Lock()
	run.State = models.RunCancelled
	run.CleanupStatus = "cancelled"
	o.mu.Unlock()
	o.emit(run, models.RunCancelled, "run_cancelled", "orchestrator", "", "Run cancelled by operator or timeout", nil)
}

func (o *Orchestrator) cloneRun(r *models.TestRun) *models.TestRun {
	cp := *r
	cp.Events = make([]models.RunEvent, len(r.Events))
	copy(cp.Events, r.Events)
	if r.OperationTraces != nil {
		cp.OperationTraces = make([]models.OperationTrace, len(r.OperationTraces))
		copy(cp.OperationTraces, r.OperationTraces)
	}
	if r.Invariants != nil {
		cp.Invariants = make([]models.SafetyInvariantResult, len(r.Invariants))
		copy(cp.Invariants, r.Invariants)
	}
	return &cp
}

func sleepCtx(ctx context.Context, d time.Duration) bool {
	if d <= 0 {
		return true
	}
	t := time.NewTimer(d)
	defer t.Stop()
	select {
	case <-ctx.Done():
		return false
	case <-t.C:
		return true
	}
}

// computeRTOBreakdown computes independent milestone and read/write recovery timings
// without substituting unrelated durations when evidence is unavailable.
func computeRTOBreakdown(st stageTimings, res workload.Result, now time.Time) (int64, *models.RTOBreakdown) {
	electionMs := int64(0)
	electionStatus := "not_separately_instrumented"
	if st.electionVerified {
		electionMs = st.electionMs
		electionStatus = "measured"
	}

	promotionMs := int64(0)
	promotionStatus := "not_applicable_or_unmeasured"
	if st.promotionVerified {
		promotionMs = st.promotionMs
		promotionStatus = "measured"
	}

	haproxyMs := int64(0)
	haproxyStatus := "unavailable"
	if st.haproxyVerified {
		haproxyMs = st.haproxyMs
		haproxyStatus = "measured"
	}

	firstReadMs := int64(0)
	readStatus := "unavailable"
	if st.firstReadVerified {
		firstReadMs = st.firstReadMs
		readStatus = "measured"
	}

	var firstWriteMs int64
	writeStatus := "unavailable"
	rtoStatus := "unavailable_no_post_recovery_write"
	if st.faultAt.IsZero() {
		rtoStatus = "unavailable_no_fault_timestamp"
	} else if res.FirstRecoveryWriteAt != nil {
		firstWriteMs = res.FirstRecoveryWriteAt.Sub(st.faultAt).Milliseconds()
		if firstWriteMs < 0 {
			firstWriteMs = 0
		}
		writeStatus = "measured"
		rtoStatus = "measured"
	}

	detectionMs := st.detectionMs
	if detectionMs == 0 && res.FirstFailureAfterAt != nil && !st.faultAt.IsZero() {
		detectionMs = res.FirstFailureAfterAt.Sub(st.faultAt).Milliseconds()
	}

	availPct := 100.0
	if res.TotalRequests > 0 {
		availPct = float64(res.ConfirmedWrites) / float64(res.TotalRequests) * 100.0
	}

	return firstWriteMs, &models.RTOBreakdown{
		FailureDetectedMs:     detectionMs,
		ElectionMs:            electionMs,
		ElectionStatus:        electionStatus,
		PromotionMs:           promotionMs,
		PromotionStatus:       promotionStatus,
		HAProxyRecoveryMs:     haproxyMs,
		HAProxyRecoveryStatus: haproxyStatus,
		FirstSQLReadMs:        firstReadMs,
		FirstSQLReadStatus:    readStatus,
		FirstSQLWriteMs:       firstWriteMs,
		FirstSQLWriteStatus:   writeStatus,
		PoolRecoveryMs:        0,
		PoolRecoveryStatus:    "not_separately_instrumented",
		RejoinMs:              st.rejoinMs,
		TotalRTOMs:            firstWriteMs,
		RTOStatus:             rtoStatus,
		AvailabilityPct:       availPct,
		MeasurementWindow:     fmt.Sprintf("%s to %s", st.faultAt.Format(time.RFC3339), now.UTC().Format(time.RFC3339)),
	}
}
