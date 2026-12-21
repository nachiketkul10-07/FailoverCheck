package cluster

import (
	"context"
	"fmt"
	"log/slog"
	"sync"
	"time"

	"failovercheck/internal/config"
	"failovercheck/internal/models"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

type Manager struct {
	cfg    config.Config
	sup    *Supervisor
	logger *slog.Logger
	mu     sync.RWMutex
	state  models.ClusterState
	reason string
	pool   *pgxpool.Pool
}

func NewManager(cfg config.Config, sup *Supervisor, logger *slog.Logger) *Manager {
	return &Manager{
		cfg:    cfg,
		sup:    sup,
		logger: logger,
		state:  models.ClusterInitializing,
		reason: "Bootstrapping etcd, Patroni PostgreSQL cluster, HAProxy, and Toxiproxy",
	}
}

func (m *Manager) Supervisor() *Supervisor {
	return m.sup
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
	return m.pool
}

func (m *Manager) BootstrapAsync(ctx context.Context) {
	go func() {
		if err := m.bootstrap(ctx); err != nil {
			m.logger.Error("cluster bootstrap failed", "error", err)
			m.SetState(models.ClusterBlocked, fmt.Sprintf("Cluster initialization failed: %v", err))
		}
	}()
}

func (m *Manager) Recover(ctx context.Context) error {
	m.SetState(models.ClusterRecovering, "Restoring cluster topology and verifying replication")
	if err := m.bootstrap(ctx); err != nil {
		m.SetState(models.ClusterDegraded, fmt.Sprintf("Recovery failed: %v", err))
		return err
	}
	return nil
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

	// 2. Start patroni-a and wait for primary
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

	// 3. Start patroni-b and wait for replica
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

	// 4. Verify HAProxy
	m.SetState(models.ClusterInitializing, "Verifying HAProxy primary routing")
	if err := waitUntil(ctx, 15*time.Second, 300*time.Millisecond, func(c context.Context) bool {
		return m.sup.CheckHAProxy(c).Status == "healthy"
	}); err != nil {
		return fmt.Errorf("haproxy did not become healthy: %w", err)
	}

	// 5. Configure Toxiproxy
	m.SetState(models.ClusterInitializing, "Configuring Toxiproxy application endpoint")
	if err := waitUntil(ctx, 15*time.Second, 300*time.Millisecond, func(c context.Context) bool {
		return m.sup.EnsureToxiproxy(c) == nil
	}); err != nil {
		return fmt.Errorf("toxiproxy setup failed: %w", err)
	}
	_ = m.sup.ClearToxics(ctx)

	// 6. Initialize disposable database & schema via HAProxy
	m.SetState(models.ClusterInitializing, "Initializing disposable workload schema and baseline SQL check")
	if err := m.ensureSchema(ctx); err != nil {
		return fmt.Errorf("schema initialization failed: %w", err)
	}

	// 7. Create/refresh pgxpool
	poolCfg, err := pgxpool.ParseConfig(m.cfg.PGAppDSN)
	if err != nil {
		return fmt.Errorf("parse app dsn: %w", err)
	}
	poolCfg.MaxConns = 8
	poolCfg.MinConns = 1
	poolCfg.MaxConnLifetime = 5 * time.Minute
	poolCfg.HealthCheckPeriod = 2 * time.Second
	poolCfg.ConnConfig.ConnectTimeout = 2 * time.Second

	pool, err := pgxpool.NewWithConfig(ctx, poolCfg)
	if err != nil {
		return fmt.Errorf("create pgxpool: %w", err)
	}

	// Baseline read/write check through Toxiproxy -> HAProxy -> Primary
	var port int
	var inRec bool
	if err := pool.QueryRow(ctx, "SELECT inet_server_port(), pg_is_in_recovery()").Scan(&port, &inRec); err != nil {
		pool.Close()
		return fmt.Errorf("baseline SQL query failed: %w", err)
	}
	if inRec {
		pool.Close()
		return fmt.Errorf("baseline endpoint routed to a standby in recovery")
	}

	m.mu.Lock()
	if m.pool != nil {
		m.pool.Close()
	}
	m.pool = pool
	m.state = models.ClusterReady
	m.reason = fmt.Sprintf("Cluster ready: primary on :%d with streaming replica verified", port)
	m.mu.Unlock()

	m.logger.Info("cluster ready", "primary_port", port)
	return nil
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
		CREATE TABLE IF NOT EXISTS fc_workload_ops (
			operation_id UUID PRIMARY KEY,
			run_id UUID NOT NULL,
			seq INT NOT NULL,
			payload TEXT NOT NULL,
			served_by_port INT NOT NULL,
			created_at TIMESTAMPTZ NOT NULL DEFAULT now()
		);
		CREATE INDEX IF NOT EXISTS idx_fc_workload_run ON fc_workload_ops (run_id, seq);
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
