package target

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"regexp"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

var safeSchemaPattern = regexp.MustCompile(`^[a-z][a-z0-9_]{0,31}$`)

func ValidateLabSchema(schema string) (string, error) {
	s := strings.TrimSpace(schema)
	if s == "" {
		return "failovercheck_lab", nil
	}
	if !safeSchemaPattern.MatchString(s) {
		return "", fmt.Errorf("invalid lab_schema %q: must match ^[a-z][a-z0-9_]{0,31}$", schema)
	}
	if s == "public" {
		return "", fmt.Errorf("invalid lab_schema %q: cannot use public schema; use an isolated schema such as failovercheck_lab", s)
	}
	return s, nil
}

type TargetConfig struct {
	WriterDSN               string   `json:"writer_dsn"`
	ReaderDSN               string   `json:"reader_dsn,omitempty"`
	NodeDSNs                []string `json:"node_dsns,omitempty"`
	PatroniURLs             []string `json:"patroni_urls,omitempty"`
	EtcdURLs                []string `json:"etcd_urls,omitempty"`
	HAProxyStatsURL         string   `json:"haproxy_stats_url,omitempty"`
	ToxiproxyURL            string   `json:"toxiproxy_url,omitempty"`
	ToxiproxyPGProxy        string   `json:"toxiproxy_pg_proxy,omitempty"`
	ToxiproxyDCSProxy       string   `json:"toxiproxy_dcs_proxy,omitempty"`
	LabSchema               string   `json:"lab_schema,omitempty"`
	AllowPrivilegedFailover bool     `json:"allow_privileged_failover,omitempty"`
	PrimaryServiceUnit      string   `json:"primary_service_unit,omitempty"`
}

type Capabilities struct {
	PostgresConnected      bool     `json:"postgres_connected"`
	PGVersion              string   `json:"pg_version,omitempty"`
	HasReplica             bool     `json:"has_replica"`
	HasPatroni             bool     `json:"has_patroni"`
	HasEtcd                bool     `json:"has_etcd"`
	HasHAProxy             bool     `json:"has_haproxy"`
	HasToxiproxy           bool     `json:"has_toxiproxy"`
	HasFailoverAdapter     bool     `json:"has_failover_adapter"`
	HasDCSIsolationAdapter bool     `json:"has_dcs_isolation_adapter"`
	Notes                  []string `json:"notes,omitempty"`
}

type NodeObservation struct {
	Label      string `json:"label"`
	Reachable  bool   `json:"reachable"`
	InRecovery bool   `json:"in_recovery"`
	Role       string `json:"role"`
	ServerPort int    `json:"server_port,omitempty"`
	Error      string `json:"error,omitempty"`
}

type ReplicationObservation struct {
	StreamingReplicas int    `json:"streaming_replicas"`
	State             string `json:"state"`
	SyncState         string `json:"sync_state,omitempty"`
	ReplayLagBytes    int64  `json:"replay_lag_bytes"`
	SentLSN           string `json:"sent_lsn,omitempty"`
	ReplayLSN         string `json:"replay_lsn,omitempty"`
}

type DiscoverySnapshot struct {
	SampledAt      time.Time              `json:"sampled_at"`
	TopologyType   string                 `json:"pg_topology_type"`
	Capabilities   Capabilities           `json:"capabilities"`
	Writer         NodeObservation        `json:"writer"`
	Reader         *NodeObservation       `json:"reader,omitempty"`
	ReaderReadOnly bool                   `json:"reader_read_only"`
	Nodes          []NodeObservation      `json:"nodes,omitempty"`
	Replication    ReplicationObservation `json:"replication"`
}

// Discover inspects the configured customer PostgreSQL environment without
// modifying customer tables or leaking DSNs/credentials.
func Discover(ctx context.Context, cfg TargetConfig) DiscoverySnapshot {
	snap := DiscoverySnapshot{
		SampledAt:    time.Now().UTC(),
		TopologyType: "standalone",
	}

	writerObs, pgVer, replObs := probeWriter(ctx, cfg.WriterDSN)
	snap.Writer = writerObs
	snap.Replication = replObs
	if writerObs.Reachable {
		snap.Capabilities.PostgresConnected = true
		snap.Capabilities.PGVersion = pgVer
	}
	if replObs.StreamingReplicas > 0 {
		snap.Capabilities.HasReplica = true
		snap.TopologyType = "streaming_replication"
	}

	if cfg.ReaderDSN != "" {
		rObs, ro := probeReaderReadOnly(ctx, cfg.ReaderDSN)
		snap.Reader = &rObs
		snap.ReaderReadOnly = ro
		if rObs.Reachable && rObs.InRecovery {
			snap.Capabilities.HasReplica = true
		}
	}

	for i, dsn := range cfg.NodeDSNs {
		obs := probeNodeRole(ctx, fmt.Sprintf("node-%d", i+1), dsn)
		snap.Nodes = append(snap.Nodes, obs)
		if obs.Reachable && obs.InRecovery {
			snap.Capabilities.HasReplica = true
		}
	}

	httpClient := &http.Client{Timeout: 3 * time.Second}

	for _, u := range cfg.PatroniURLs {
		if checkHTTPUp(ctx, httpClient, strings.TrimRight(u, "/")+"/patroni") {
			snap.Capabilities.HasPatroni = true
			snap.TopologyType = "patroni_ha"
			break
		}
	}
	for _, u := range cfg.EtcdURLs {
		if checkHTTPUp(ctx, httpClient, strings.TrimRight(u, "/")+"/health") {
			snap.Capabilities.HasEtcd = true
			break
		}
	}
	if cfg.HAProxyStatsURL != "" && checkHTTPUp(ctx, httpClient, cfg.HAProxyStatsURL) {
		snap.Capabilities.HasHAProxy = true
	}
	if cfg.ToxiproxyURL != "" && checkHTTPUp(ctx, httpClient, strings.TrimRight(cfg.ToxiproxyURL, "/")+"/version") {
		snap.Capabilities.HasToxiproxy = true
		if cfg.ToxiproxyDCSProxy != "" {
			snap.Capabilities.HasDCSIsolationAdapter = true
		}
	}
	if cfg.AllowPrivilegedFailover && cfg.PrimaryServiceUnit != "" && snap.Capabilities.HasPatroni && snap.Capabilities.HasReplica {
		snap.Capabilities.HasFailoverAdapter = true
	}

	if !snap.Capabilities.HasReplica {
		snap.Capabilities.Notes = append(snap.Capabilities.Notes, "No streaming replica detected; failover scenarios are disabled.")
	}
	if !snap.Capabilities.HasPatroni {
		snap.Capabilities.Notes = append(snap.Capabilities.Notes, "Patroni REST API not configured; automatic switchover/failover orchestration unavailable.")
	}

	return snap
}

func probeWriter(ctx context.Context, dsn string) (NodeObservation, string, ReplicationObservation) {
	obs := NodeObservation{Label: "writer", Role: "unknown"}
	var repl ReplicationObservation
	if strings.TrimSpace(dsn) == "" {
		obs.Error = "writer_dsn not configured"
		return obs, "", repl
	}
	pCtx, cancel := context.WithTimeout(ctx, 4*time.Second)
	defer cancel()

	conn, err := pgx.Connect(pCtx, dsn)
	if err != nil {
		obs.Error = "connection failed"
		return obs, "", repl
	}
	defer conn.Close(context.Background())

	var inRec bool
	var port int
	var ver string
	if err := conn.QueryRow(pCtx, "SELECT pg_is_in_recovery(), inet_server_port(), current_setting('server_version')").Scan(&inRec, &port, &ver); err != nil {
		obs.Error = "probe query failed"
		return obs, "", repl
	}
	obs.Reachable = true
	obs.InRecovery = inRec
	obs.ServerPort = port
	if inRec {
		obs.Role = "replica"
	} else {
		obs.Role = "primary"
	}

	// Best-effort replication inspection (requires pg_stat_replication visibility)
	rows, err := conn.Query(pCtx, `
		SELECT COALESCE(state,''), COALESCE(sync_state,''),
		       COALESCE(sent_lsn::text,''), COALESCE(replay_lsn::text,''),
		       COALESCE(pg_wal_lsn_diff(sent_lsn, replay_lsn)::bigint, 0)
		FROM pg_stat_replication
		LIMIT 4`)
	if err == nil {
		defer rows.Close()
		for rows.Next() {
			var st, ss, sent, rep string
			var lag int64
			if rows.Scan(&st, &ss, &sent, &rep, &lag) == nil {
				repl.StreamingReplicas++
				if repl.State == "" {
					repl.State = st
					repl.SyncState = ss
					repl.SentLSN = sent
					repl.ReplayLSN = rep
					repl.ReplayLagBytes = lag
				}
			}
		}
	}
	return obs, ver, repl
}

func probeReaderReadOnly(ctx context.Context, dsn string) (NodeObservation, bool) {
	obs := NodeObservation{Label: "reader", Role: "unknown"}
	pCtx, cancel := context.WithTimeout(ctx, 4*time.Second)
	defer cancel()

	conn, err := pgx.Connect(pCtx, dsn)
	if err != nil {
		obs.Error = "reader connection failed"
		return obs, false
	}
	defer conn.Close(context.Background())

	var inRec bool
	var port int
	if err := conn.QueryRow(pCtx, "SELECT pg_is_in_recovery(), inet_server_port()").Scan(&inRec, &port); err != nil {
		obs.Error = "reader probe failed"
		return obs, false
	}
	obs.Reachable = true
	obs.InRecovery = inRec
	obs.ServerPort = port
	if inRec {
		obs.Role = "replica"
	} else {
		obs.Role = "primary"
	}

	_, execErr := conn.Exec(pCtx, "CREATE TEMP TABLE _fc_ro_check(x int)")
	var pgErr *pgconn.PgError
	if errors.As(execErr, &pgErr) && pgErr.Code == "25006" {
		return obs, true
	}
	return obs, false
}

func probeNodeRole(ctx context.Context, label, dsn string) NodeObservation {
	obs := NodeObservation{Label: label, Role: "unknown"}
	pCtx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()

	conn, err := pgx.Connect(pCtx, dsn)
	if err != nil {
		obs.Error = "unreachable"
		return obs
	}
	defer conn.Close(context.Background())

	var inRec bool
	var port int
	if err := conn.QueryRow(pCtx, "SELECT pg_is_in_recovery(), inet_server_port()").Scan(&inRec, &port); err != nil {
		obs.Error = "probe failed"
		return obs
	}
	obs.Reachable = true
	obs.InRecovery = inRec
	obs.ServerPort = port
	if inRec {
		obs.Role = "replica"
	} else {
		obs.Role = "primary"
	}
	return obs
}

func checkHTTPUp(ctx context.Context, c *http.Client, url string) bool {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return false
	}
	resp, err := c.Do(req)
	if err != nil {
		return false
	}
	resp.Body.Close()
	return resp.StatusCode >= 200 && resp.StatusCode < 400
}
