package cluster

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"sync"
	"time"

	"failovercheck/internal/config"
	"failovercheck/internal/models"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
)

type Manager struct {
	cfg         config.Config
	sup         *Supervisor
	logger      *slog.Logger
	mu          sync.RWMutex
	lifecycleMu sync.Mutex
	recovering  bool
	state       models.ClusterState
	reason      string
	writerPool  *pgxpool.Pool
	readerPool  *pgxpool.Pool
}

func NewManager(cfg config.Config, sup *Supervisor, logger *slog.Logger) *Manager {
	return &Manager{
		cfg:    cfg,
		sup:    sup,
		logger: logger,
		state:  models.ClusterInitializing,
		reason: "Bootstrapping etcd, Toxiproxy, Patroni PostgreSQL cluster, and HAProxy",
	}
}

func (m *Manager) Supervisor() *Supervisor {
	return m.sup
}

func (m *Manager) LockLifecycle() {
	m.lifecycleMu.Lock()
}

func (m *Manager) TryLockLifecycle() bool {
	return m.lifecycleMu.TryLock()
}

func (m *Manager) UnlockLifecycle() {
	m.lifecycleMu.Unlock()
}

func (m *Manager) State() (models.ClusterState, string) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	return m.state, m.reason
}

func (m *Manager) SetState(st models.ClusterState, reason string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.state = st
	m.reason = reason
}

func (m *Manager) Pool() *pgxpool.Pool {
	m.mu.RLock()
	defer m.mu.RUnlock()
	return m.writerPool
}

func (m *Manager) ReaderPool() *pgxpool.Pool {
	m.mu.RLock()
	defer m.mu.RUnlock()
	return m.readerPool
}

func (m *Manager) PoolMetrics(ctx context.Context) models.PoolMetrics {
	m.mu.RLock()
	wp := m.writerPool
	rp := m.readerPool
	m.mu.RUnlock()

	var pm models.PoolMetrics
	if wp != nil {
		st := wp.Stat()
		pm.WriterTotalConns = st.TotalConns()
		pm.WriterAcquiredConns = st.AcquiredConns()
		pm.WriterIdleConns = st.IdleConns()
	}
	if rp != nil {
		st := rp.Stat()
		pm.ReaderTotalConns = st.TotalConns()
		pm.ReaderAcquiredConns = st.AcquiredConns()
		pm.ReaderIdleConns = st.IdleConns()

		qCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
		var port int
		var inRec bool
		if err := rp.QueryRow(qCtx, "SELECT inet_server_port(), pg_is_in_recovery()").Scan(&port, &inRec); err == nil && inRec {
			pm.ReaderHealthy = true
			pm.ReaderPort = port
		}
		cancel()
	}
	return pm
}

func (m *Manager) VerifyReaderReadOnly(ctx context.Context) (port int, readOnlyRejected bool, err error) {
	rp := m.ReaderPool()
	if rp == nil {
		return 0, false, fmt.Errorf("reader pool not initialized")
	}
	var inRec bool
	if err := rp.QueryRow(ctx, "SELECT inet_server_port(), pg_is_in_recovery()").Scan(&port, &inRec); err != nil {
		return 0, false, fmt.Errorf("reader recovery probe failed: %w", err)
	}
	if !inRec {
		return port, false, fmt.Errorf("reader endpoint :%d routed to primary instead of standby", port)
	}
	_, wErr := rp.Exec(ctx, "CREATE TEMP TABLE _fc_ro_probe(x int)")
	if wErr == nil {
		return port, false, fmt.Errorf("expected SQLSTATE 25006 read-only rejection on standby :%d, but write succeeded", port)
	}
	var pgErr *pgconn.PgError
	if errors.As(wErr, &pgErr) && pgErr.Code == "25006" {
		return port, true, nil
	}
	return port, false, fmt.Errorf("reader write probe failed with non-25006 error on :%d: %w", port, wErr)
}

func (m *Manager) BootstrapAsync(ctx context.Context) {
	go func() {
		m.lifecycleMu.Lock()
		defer m.lifecycleMu.Unlock()
		if err := m.bootstrap(ctx); err != nil {
			m.logger.Error("cluster bootstrap failed", "error", err)
			m.SetState(models.ClusterBlocked, fmt.Sprintf("Cluster initialization failed: %v", err))
		}
	}()
}

// TryStartRecovery enforces single-flight recovery and rejects recovery when
// the cluster is already healthy or an experiment holds the lifecycle lock.
func (m *Manager) TryStartRecovery(ctx context.Context) (int, string, string) {
	if !m.lifecycleMu.TryLock() {
		return 409, "lifecycle_busy", "An experiment or recovery operation is already in progress"
	}
	st, _ := m.State()
	if st == models.ClusterReady {
		m.lifecycleMu.Unlock()
		return 409, "recovery_not_needed", "Cluster is already healthy and ready"
	}
	if st == models.ClusterInitializing || st == models.ClusterRecovering {
		m.lifecycleMu.Unlock()
		return 409, "recovery_in_progress", "Cluster is already initializing or recovering"
	}

	m.mu.Lock()
	if m.recovering {
		m.mu.Unlock()
		m.lifecycleMu.Unlock()
		return 409, "recovery_in_progress", "Recovery already in progress"
	}
	m.recovering = true
	m.mu.Unlock()

	m.SetState(models.ClusterRecovering, "Restoring cluster topology, DCS proxy, and replication")
	go func() {
		defer m.lifecycleMu.Unlock()
		defer func() {
			m.mu.Lock()
			m.recovering = false
			m.mu.Unlock()
		}()
		recCtx, cancel := context.WithTimeout(ctx, 75*time.Second)
		defer cancel()
		if err := m.bootstrap(recCtx); err != nil {
			m.logger.Error("cluster recovery failed", "error", err)
			m.SetState(models.ClusterDegraded, fmt.Sprintf("Recovery failed: %v", err))
		}
	}()
	return 202, "", "Cluster recovery initiated"
}

func (m *Manager) bootstrap(ctx context.Context) error {
	if m.cfg.PGAppDSN == "" || m.cfg.PGSuperPassword == "" {
		return fmt.Errorf("database credentials not configured; cluster supervisor unavailable")
	}

	// 1. Wait for etcd
	m.SetState(models.ClusterInitializing, "Waiting for etcd coordination service")
	if err := waitUntil(ctx, 20*time.Second, 250*time.Millisecond, func(c context.Context) bool {
		return m.sup.CheckEtcd(c).Status == "healthy"
	}); err != nil {
		return fmt.Errorf("etcd did not become healthy: %w", err)
	}

	// 2. Configure Toxiproxy (both pg :15432 and dcs :12379) BEFORE starting Patroni
	m.SetState(models.ClusterInitializing, "Configuring Toxiproxy pg (:15432) and dcs (:12379) proxies")
	if err := waitUntil(ctx, 15*time.Second, 300*time.Millisecond, func(c context.Context) bool {
		return m.sup.EnsureToxiproxies(c) == nil
	}); err != nil {
		return fmt.Errorf("toxiproxy setup failed: %w", err)
	}
	_ = m.sup.ClearToxics(ctx)

	// 3. Start patroni-a and wait for primary
	m.SetState(models.ClusterInitializing, "Starting Patroni node pg-a (initial primary)")
	if err := m.sup.StartService("patroni-a"); err != nil {
		return fmt.Errorf("start patroni-a: %w", err)
	}
	if err := waitUntil(ctx, 45*time.Second, 500*time.Millisecond, func(c context.Context) bool {
		_, pgA := m.sup.CheckPatroni(c, "pg-a")
		_, pgB := m.sup.CheckPatroni(c, "pg-b")
		return (pgA.Status == "healthy" && pgA.Role == "primary") || (pgB.Status == "healthy" && pgB.Role == "primary")
	}); err != nil {
		return fmt.Errorf("initial primary did not become ready: %w", err)
	}

	// 4. Start patroni-b and wait for replica
	m.SetState(models.ClusterInitializing, "Starting Patroni node pg-b (streaming replica)")
	if err := m.sup.StartService("patroni-b"); err != nil {
		return fmt.Errorf("start patroni-b: %w", err)
	}
	if err := waitUntil(ctx, 45*time.Second, 500*time.Millisecond, func(c context.Context) bool {
		topo := m.sup.CurrentTopology(c)
		return topo.PostgresA.Status == "healthy" && topo.PostgresB.Status == "healthy" &&
			(topo.PostgresA.Role == "primary" || topo.PostgresB.Role == "primary") &&
			topo.Replication.Healthy
	}); err != nil {
		return fmt.Errorf("streaming replication did not establish: %w", err)
	}

	// 5. Verify HAProxy
	m.SetState(models.ClusterInitializing, "Verifying HAProxy writer (:6432) and reader (:6433) routing")
	if err := waitUntil(ctx, 15*time.Second, 300*time.Millisecond, func(c context.Context) bool {
		return m.sup.CheckHAProxy(c).Status == "healthy"
	}); err != nil {
		return fmt.Errorf("haproxy did not become healthy: %w", err)
	}

	// 6. Initialize disposable database & schema via HAProxy
	m.SetState(models.ClusterInitializing, "Initializing disposable workload schema and baseline SQL check")
	if err := m.ensureSchema(ctx); err != nil {
		return fmt.Errorf("schema initialization failed: %w", err)
	}

	// 7. Create/refresh writer and reader pgxpools with explicit TCP keepalive
	writerPool, err := newResilientPool(ctx, m.cfg.PGAppDSN, 8)
	if err != nil {
		return fmt.Errorf("create writer pgxpool: %w", err)
	}
	var port int
	var inRec bool
	if err := writerPool.QueryRow(ctx, "SELECT inet_server_port(), pg_is_in_recovery()").Scan(&port, &inRec); err != nil || inRec {
		writerPool.Close()
		return fmt.Errorf("baseline writer SQL check failed (port=%d, in_recovery=%v, err=%v)", port, inRec, err)
	}

	var readerPool *pgxpool.Pool
	if m.cfg.PGReaderDSN != "" {
		rp, err := newResilientPool(ctx, m.cfg.PGReaderDSN, 4)
		if err == nil {
			readerPool = rp
		}
	}

	m.mu.Lock()
	if m.writerPool != nil {
		m.writerPool.Close()
	}
	if m.readerPool != nil {
		m.readerPool.Close()
	}
	m.writerPool = writerPool
	m.readerPool = readerPool
	m.state = models.ClusterReady
	m.reason = fmt.Sprintf("Cluster ready: primary on :%d with streaming replica verified", port)
	m.mu.Unlock()

	m.logger.Info("cluster ready", "primary_port", port)
	return nil
}

func newResilientPool(ctx context.Context, dsn string, maxConns int32) (*pgxpool.Pool, error) {
	poolCfg, err := pgxpool.ParseConfig(dsn)
	if err != nil {
		return nil, err
	}
	dialer := &net.Dialer{
		Timeout:   2 * time.Second,
		KeepAlive: 5 * time.Second,
	}
	poolCfg.MaxConns = maxConns
	poolCfg.MinConns = 0
	poolCfg.MaxConnLifetime = 5 * time.Minute
	poolCfg.MaxConnIdleTime = 2 * time.Minute
	poolCfg.HealthCheckPeriod = 2 * time.Second
	poolCfg.ConnConfig.ConnectTimeout = 2 * time.Second
	poolCfg.ConnConfig.DialFunc = dialer.DialContext
	return pgxpool.NewWithConfig(ctx, poolCfg)
}

func (m *Manager) ensureSchema(ctx context.Context) error {
	superConn, err := pgx.Connect(ctx, fmt.Sprintf("postgres://postgres:%s@127.0.0.1:6432/postgres?sslmode=disable&connect_timeout=3", m.cfg.PGSuperPassword))
	if err != nil {
		return err
	}
	var exists bool
	err = superConn.QueryRow(ctx, "SELECT EXISTS(SELECT 1 FROM pg_database WHERE datname = 'failovercheck')").Scan(&exists)
	if err == nil && !exists {
		_, err = superConn.Exec(ctx, "CREATE DATABASE failovercheck OWNER appuser")
	}
	superConn.Close(ctx)
	if err != nil {
		return err
	}

	appConn, err := pgx.Connect(ctx, m.cfg.PGAppDSN)
	if err != nil {
		return err
	}
	defer appConn.Close(ctx)

	_, err = appConn.Exec(ctx, `
		CREATE SCHEMA IF NOT EXISTS failovercheck_lab;
		CREATE TABLE IF NOT EXISTS failovercheck_lab.fc_workload_ops (
			operation_id UUID PRIMARY KEY,
			run_id UUID NOT NULL,
			client_id TEXT NOT NULL,
			seq INT NOT NULL,
			payload_hash TEXT NOT NULL,
			payload TEXT NOT NULL,
			phase TEXT NOT NULL,
			served_by_port INT NOT NULL,
			created_at TIMESTAMPTZ NOT NULL DEFAULT now()
		);
		CREATE INDEX IF NOT EXISTS idx_fc_workload_run ON failovercheck_lab.fc_workload_ops (run_id, seq);
	`)
	return err
}

func waitUntil(ctx context.Context, timeout, interval time.Duration, fn func(context.Context) bool) error {
	deadline := time.Now().Add(timeout)
	for {
		if fn(ctx) {
			return nil
		}
		if time.Now().After(deadline) {
			return fmt.Errorf("timed out after %s", timeout)
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(interval):
		}
	}
}
