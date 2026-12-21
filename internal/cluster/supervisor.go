package cluster

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"

	"failovercheck/internal/config"
	"failovercheck/internal/models"

	"github.com/jackc/pgx/v5"
)

type Supervisor struct {
	cfg        config.Config
	httpClient *http.Client
}

func NewSupervisor(cfg config.Config) *Supervisor {
	return &Supervisor{
		cfg: cfg,
		httpClient: &http.Client{
			Timeout: 4 * time.Second,
		},
	}
}

func (s *Supervisor) ReadMemoryMetrics() models.MemoryMetrics {
	// Cgroup v2
	limit, errLim := readUint64File("/sys/fs/cgroup/memory.max")
	curr, errCur := readUint64File("/sys/fs/cgroup/memory.current")
	peak, _ := readUint64File("/sys/fs/cgroup/memory.peak")
	source := "cgroup-v2"

	if errLim != nil || errCur != nil || limit == 0 {
		// Fallback to /proc/meminfo for non-cgroup environments
		source = "proc-meminfo"
		limit, curr = readProcMemInfo()
	}

	var headroom uint64
	if limit > curr {
		headroom = limit - curr
	}
	var pct float64
	if limit > 0 {
		pct = float64(curr) / float64(limit) * 100.0
	}
	return models.MemoryMetrics{
		LimitBytes:    limit,
		CurrentBytes:  curr,
		PeakBytes:     peak,
		HeadroomBytes: headroom,
		HeadroomMB:    float64(headroom) / (1024.0 * 1024.0),
		UsagePercent:  pct,
		Source:        source,
	}
}

func (s *Supervisor) ReadCPUMetrics() models.CPUMetrics {
	raw := "unknown"
	var cores float64
	if b, err := os.ReadFile("/sys/fs/cgroup/cpu.max"); err == nil {
		raw = strings.TrimSpace(string(b))
		fields := strings.Fields(raw)
		if len(fields) == 2 && fields[0] != "max" {
			q, err1 := strconv.ParseFloat(fields[0], 64)
			p, err2 := strconv.ParseFloat(fields[1], 64)
			if err1 == nil && err2 == nil && p > 0 {
				cores = q / p
			}
		}
	}
	var usageUsec uint64
	if b, err := os.ReadFile("/sys/fs/cgroup/cpu.stat"); err == nil {
		for _, line := range strings.Split(string(b), "\n") {
			if strings.HasPrefix(line, "usage_usec ") {
				fields := strings.Fields(line)
				if len(fields) == 2 {
					usageUsec, _ = strconv.ParseUint(fields[1], 10, 64)
				}
			}
		}
	}
	return models.CPUMetrics{
		QuotaRaw:   raw,
		CoresLimit: cores,
		UsageUsec:  usageUsec,
	}
}

func readUint64File(path string) (uint64, error) {
	b, err := os.ReadFile(path)
	if err != nil {
		return 0, err
	}
	s := strings.TrimSpace(string(b))
	if s == "max" {
		return 0, errors.New("max")
	}
	return strconv.ParseUint(s, 10, 64)
}

func readProcMemInfo() (uint64, uint64) {
	b, err := os.ReadFile("/proc/meminfo")
	if err != nil {
		return 0, 0
	}
	var totalKB, availKB uint64
	for _, line := range strings.Split(string(b), "\n") {
		if strings.HasPrefix(line, "MemTotal:") {
			fields := strings.Fields(line)
			if len(fields) >= 2 {
				totalKB, _ = strconv.ParseUint(fields[1], 10, 64)
			}
		} else if strings.HasPrefix(line, "MemAvailable:") {
			fields := strings.Fields(line)
			if len(fields) >= 2 {
				availKB, _ = strconv.ParseUint(fields[1], 10, 64)
			}
		}
	}
	usedKB := uint64(0)
	if totalKB > availKB {
		usedKB = totalKB - availKB
	}
	return totalKB * 1024, usedKB * 1024
}

func (s *Supervisor) CheckEtcd(ctx context.Context) models.ComponentHealth {
	req, _ := http.NewRequestWithContext(ctx, http.MethodGet, s.cfg.EtcdURL+"/health", nil)
	resp, err := s.httpClient.Do(req)
	if err != nil {
		return models.ComponentHealth{Name: "etcd", Status: "down", Detail: "unreachable", Port: 2379}
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusOK {
		return models.ComponentHealth{Name: "etcd", Status: "healthy", Role: "dcs", Detail: "etcd3 healthy", Port: 2379}
	}
	return models.ComponentHealth{Name: "etcd", Status: "degraded", Detail: fmt.Sprintf("http %d", resp.StatusCode), Port: 2379}
}

type patroniStateResp struct {
	State    string `json:"state"`
	Role     string `json:"role"`
	Timeline int    `json:"timeline"`
}

func (s *Supervisor) CheckPatroni(ctx context.Context, node string) (models.ComponentHealth, models.ComponentHealth) {
	url := s.cfg.PatroniAURL
	pgPort := 5432
	patroniPort := 8008
	name := "patroni-a"
	pgName := "pg-a"
	if node == "pg-b" {
		url = s.cfg.PatroniBURL
		pgPort = 5433
		patroniPort = 8009
		name = "patroni-b"
		pgName = "pg-b"
	}

	req, _ := http.NewRequestWithContext(ctx, http.MethodGet, url+"/patroni", nil)
	resp, err := s.httpClient.Do(req)
	if err != nil {
		return models.ComponentHealth{Name: name, Status: "down", Detail: "agent unreachable", Port: patroniPort},
			models.ComponentHealth{Name: pgName, Status: "down", Role: "unknown", Port: pgPort}
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(io.LimitReader(resp.Body, 8192))
	var st patroniStateResp
	if err := json.Unmarshal(body, &st); err != nil {
		return models.ComponentHealth{Name: name, Status: "degraded", Detail: "invalid status", Port: patroniPort},
			models.ComponentHealth{Name: pgName, Status: "unknown", Role: "unknown", Port: pgPort}
	}

	pgStatus := "down"
	if st.State == "running" {
		pgStatus = "healthy"
	} else if st.State == "starting" || st.State == "restarting" || st.State == "creating replica" {
		pgStatus = "degraded"
	}
	role := st.Role
	if role == "master" {
		role = "primary"
	}
	return models.ComponentHealth{Name: name, Status: "healthy", Role: role, Detail: st.State, Port: patroniPort, Timeline: st.Timeline},
		models.ComponentHealth{Name: pgName, Status: pgStatus, Role: role, Detail: st.State, Port: pgPort, Timeline: st.Timeline}
}

func (s *Supervisor) CheckHAProxy(ctx context.Context) models.ComponentHealth {
	req, _ := http.NewRequestWithContext(ctx, http.MethodGet, s.cfg.HAProxyStatsURL, nil)
	resp, err := s.httpClient.Do(req)
	if err != nil {
		return models.ComponentHealth{Name: "haproxy", Status: "down", Detail: "unreachable", Port: 6432}
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusOK {
		return models.ComponentHealth{Name: "haproxy", Status: "healthy", Role: "router", Detail: "routing primary on :6432", Port: 6432}
	}
	return models.ComponentHealth{Name: "haproxy", Status: "degraded", Detail: fmt.Sprintf("http %d", resp.StatusCode), Port: 6432}
}

func (s *Supervisor) CheckToxiproxy(ctx context.Context) models.ComponentHealth {
	req, _ := http.NewRequestWithContext(ctx, http.MethodGet, s.cfg.ToxiproxyURL+"/proxies/pg", nil)
	resp, err := s.httpClient.Do(req)
	if err != nil {
		return models.ComponentHealth{Name: "toxiproxy", Status: "down", Detail: "unreachable", Port: 15432}
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusOK {
		return models.ComponentHealth{Name: "toxiproxy", Status: "healthy", Role: "fault-proxy", Detail: "proxy pg active on :15432", Port: 15432}
	}
	return models.ComponentHealth{Name: "toxiproxy", Status: "degraded", Detail: fmt.Sprintf("http %d", resp.StatusCode), Port: 15432}
}

func (s *Supervisor) StartService(serviceName string) error {
	if !isAllowedService(serviceName) {
		return fmt.Errorf("disallowed service: %s", serviceName)
	}
	cmd := exec.Command("s6-svc", "-u", "/run/service/"+serviceName)
	return cmd.Run()
}

func (s *Supervisor) SuppressRestart(serviceName string) error {
	if !isAllowedService(serviceName) {
		return fmt.Errorf("disallowed service: %s", serviceName)
	}
	cmd := exec.Command("s6-svc", "-o", "/run/service/"+serviceName)
	return cmd.Run()
}

// KillPrimaryProcessGroup simulates an unexpected primary crash:
// 1. Suppresses s6 automatic restart (-o) so Patroni cannot immediately respawn.
// 2. Sends SIGKILL to the Patroni agent and its managed PostgreSQL processes so the etcd leader lease expires.
func (s *Supervisor) KillPrimaryProcessGroup(node string) error {
	var svc, patroniPattern, pgPattern, postmasterPidFile string
	switch node {
	case "pg-a":
		svc = "patroni-a"
		patroniPattern = "/etc/patroni/patroni-a.yml"
		pgPattern = "/var/lib/postgresql/data-a"
		postmasterPidFile = "/var/lib/postgresql/data-a/postmaster.pid"
	case "pg-b":
		svc = "patroni-b"
		patroniPattern = "/etc/patroni/patroni-b.yml"
		pgPattern = "/var/lib/postgresql/data-b"
		postmasterPidFile = "/var/lib/postgresql/data-b/postmaster.pid"
	default:
		return fmt.Errorf("invalid node: %s", node)
	}

	// Collect PIDs deterministically from s6-svstat and postmaster.pid before suppressing restart
	pidSet := make(map[int]struct{})
	if svPid, err := readS6ServicePID(svc); err == nil && svPid > 1 {
		pidSet[svPid] = struct{}{}
	}
	if pgPid, err := readPostmasterPID(postmasterPidFile); err == nil && pgPid > 1 {
		pidSet[pgPid] = struct{}{}
	}
	for _, pat := range []string{patroniPattern, pgPattern} {
		pids, _ := findPIDsByCmdline(pat)
		for _, pid := range pids {
			pidSet[pid] = struct{}{}
		}
	}

	if err := s.SuppressRestart(svc); err != nil {
		return fmt.Errorf("suppress restart %s: %w", svc, err)
	}

	killed := 0
	var lastKillErr error
	for pid := range pidSet {
		if err := syscall.Kill(pid, syscall.SIGKILL); err == nil {
			killed++
		} else {
			lastKillErr = err
		}
	}
	if killed == 0 {
		return fmt.Errorf("no running processes killed for %s (candidates=%d, lastErr=%v)", node, len(pidSet), lastKillErr)
	}
	return nil
}

func readS6ServicePID(serviceName string) (int, error) {
	out, err := exec.Command("s6-svstat", "/run/service/"+serviceName).Output()
	if err != nil {
		return 0, err
	}
	// Format: "up (pid 123) 45 seconds"
	s := string(out)
	idx := strings.Index(s, "(pid ")
	if idx < 0 {
		return 0, fmt.Errorf("unexpected s6-svstat output: %s", strings.TrimSpace(s))
	}
	rest := s[idx+5:]
	end := strings.IndexByte(rest, ')')
	if end < 0 {
		return 0, fmt.Errorf("unexpected s6-svstat output: %s", strings.TrimSpace(s))
	}
	return strconv.Atoi(strings.TrimSpace(rest[:end]))
}

func readPostmasterPID(path string) (int, error) {
	b, err := os.ReadFile(path)
	if err != nil {
		return 0, err
	}
	lines := strings.SplitN(string(b), "\n", 2)
	if len(lines) == 0 {
		return 0, fmt.Errorf("empty postmaster.pid")
	}
	return strconv.Atoi(strings.TrimSpace(lines[0]))
}

func findPIDsByCmdline(substr string) ([]int, error) {
	entries, err := os.ReadDir("/proc")
	if err != nil {
		return nil, err
	}
	var pids []int
	for _, e := range entries {
		if !e.IsDir() {
			continue
		}
		pid, err := strconv.Atoi(e.Name())
		if err != nil || pid <= 1 {
			continue
		}
		b, err := os.ReadFile(filepath.Join("/proc", e.Name(), "cmdline"))
		if err != nil {
			continue
		}
		cmdline := strings.ReplaceAll(string(b), "\x00", " ")
		if strings.Contains(cmdline, substr) {
			pids = append(pids, pid)
		}
	}
	return pids, nil
}

func isAllowedService(name string) bool {
	switch name {
	case "patroni-a", "patroni-b", "etcd", "haproxy", "toxiproxy":
		return true
	default:
		return false
	}
}

func (s *Supervisor) TriggerSwitchover(ctx context.Context, leader, candidate string) error {
	url := s.cfg.PatroniAURL
	if leader == "pg-b" {
		url = s.cfg.PatroniBURL
	}
	payload, _ := json.Marshal(map[string]string{
		"leader":    leader,
		"candidate": candidate,
	})
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, url+"/switchover", bytes.NewReader(payload))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := s.httpClient.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		body, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
		return fmt.Errorf("patroni switchover returned %d: %s", resp.StatusCode, strings.TrimSpace(string(body)))
	}
	return nil
}

func (s *Supervisor) EnsureToxiproxy(ctx context.Context) error {
	// Check if proxy exists
	req, _ := http.NewRequestWithContext(ctx, http.MethodGet, s.cfg.ToxiproxyURL+"/proxies/pg", nil)
	resp, err := s.httpClient.Do(req)
	if err == nil {
		resp.Body.Close()
		if resp.StatusCode == http.StatusOK {
			return s.EnableToxiproxy(ctx)
		}
	}
	payload := `{"name":"pg","listen":"127.0.0.1:15432","upstream":"127.0.0.1:6432","enabled":true}`
	req2, _ := http.NewRequestWithContext(ctx, http.MethodPost, s.cfg.ToxiproxyURL+"/proxies", strings.NewReader(payload))
	req2.Header.Set("Content-Type", "application/json")
	resp2, err := s.httpClient.Do(req2)
	if err != nil {
		return err
	}
	defer resp2.Body.Close()
	if resp2.StatusCode >= 300 {
		return fmt.Errorf("toxiproxy create returned %d", resp2.StatusCode)
	}
	return nil
}

func (s *Supervisor) DisableToxiproxy(ctx context.Context) error {
	return s.setProxyEnabled(ctx, false)
}

func (s *Supervisor) EnableToxiproxy(ctx context.Context) error {
	return s.setProxyEnabled(ctx, true)
}

func (s *Supervisor) setProxyEnabled(ctx context.Context, enabled bool) error {
	payload, _ := json.Marshal(map[string]bool{"enabled": enabled})
	req, _ := http.NewRequestWithContext(ctx, http.MethodPost, s.cfg.ToxiproxyURL+"/proxies/pg", bytes.NewReader(payload))
	req.Header.Set("Content-Type", "application/json")
	resp, err := s.httpClient.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 300 {
		return fmt.Errorf("toxiproxy update returned %d", resp.StatusCode)
	}
	return nil
}

func (s *Supervisor) AddLatencyToxic(ctx context.Context, latencyMs int) error {
	_ = s.ClearToxics(ctx)
	payload, _ := json.Marshal(map[string]any{
		"name":     "latency_down",
		"type":     "latency",
		"stream":   "downstream",
		"toxicity": 1.0,
		"attributes": map[string]int{
			"latency": latencyMs,
			"jitter":  latencyMs / 5,
		},
	})
	req, _ := http.NewRequestWithContext(ctx, http.MethodPost, s.cfg.ToxiproxyURL+"/proxies/pg/toxics", bytes.NewReader(payload))
	req.Header.Set("Content-Type", "application/json")
	resp, err := s.httpClient.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 300 {
		return fmt.Errorf("toxiproxy add toxic returned %d", resp.StatusCode)
	}
	return nil
}

func (s *Supervisor) ClearToxics(ctx context.Context) error {
	req, _ := http.NewRequestWithContext(ctx, http.MethodDelete, s.cfg.ToxiproxyURL+"/proxies/pg/toxics/latency_down", nil)
	resp, err := s.httpClient.Do(req)
	if err != nil {
		return err
	}
	resp.Body.Close()
	return nil
}

func (s *Supervisor) QueryReplicationInfo(ctx context.Context, primaryPort int) models.ReplicationInfo {
	info := models.ReplicationInfo{
		SampledAt: time.Now().UTC().Format(time.RFC3339),
		State:     "unknown",
	}
	if primaryPort == 0 || s.cfg.PGSuperPassword == "" {
		return info
	}
	dsn := fmt.Sprintf("postgres://postgres:%s@127.0.0.1:%d/postgres?sslmode=disable&connect_timeout=2", s.cfg.PGSuperPassword, primaryPort)
	conn, err := pgx.Connect(ctx, dsn)
	if err != nil {
		return info
	}
	defer conn.Close(ctx)

	row := conn.QueryRow(ctx, `
		SELECT application_name, state, sync_state,
		       COALESCE(sent_lsn::text, ''), COALESCE(write_lsn::text, ''),
		       COALESCE(flush_lsn::text, ''), COALESCE(replay_lsn::text, ''),
		       COALESCE(pg_wal_lsn_diff(sent_lsn, replay_lsn)::bigint, 0)
		FROM pg_stat_replication
		LIMIT 1
	`)
	var appName, state, syncState, sent, write, flush, replay string
	var lagBytes int64
	if err := row.Scan(&appName, &state, &syncState, &sent, &write, &flush, &replay, &lagBytes); err != nil {
		return info
	}
	info.ApplicationName = appName
	info.State = state
	info.SyncState = syncState
	info.SentLSN = sent
	info.WriteLSN = write
	info.FlushLSN = flush
	info.ReplayLSN = replay
	info.LagBytes = lagBytes
	info.Healthy = (state == "streaming")
	return info
}

func (s *Supervisor) CurrentTopology(ctx context.Context) models.ClusterTopology {
	etcd := s.CheckEtcd(ctx)
	patA, pgA := s.CheckPatroni(ctx, "pg-a")
	patB, pgB := s.CheckPatroni(ctx, "pg-b")
	haproxy := s.CheckHAProxy(ctx)
	toxi := s.CheckToxiproxy(ctx)

	primaryPort := 0
	if pgA.Role == "primary" && pgA.Status == "healthy" {
		primaryPort = 5432
	} else if pgB.Role == "primary" && pgB.Status == "healthy" {
		primaryPort = 5433
	}
	repl := s.QueryReplicationInfo(ctx, primaryPort)

	return models.ClusterTopology{
		BootID:      s.cfg.BootID,
		SampledAt:   time.Now().UTC().Format(time.RFC3339),
		Etcd:        etcd,
		PatroniA:    patA,
		PatroniB:    patB,
		PostgresA:   pgA,
		PostgresB:   pgB,
		HAProxy:     haproxy,
		Toxiproxy:   toxi,
		Replication: repl,
	}
}
