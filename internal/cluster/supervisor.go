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
	"github.com/jackc/pgx/v5/pgconn"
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
	limit, errLim := readUint64File("/sys/fs/cgroup/memory.max")
	curr, errCur := readUint64File("/sys/fs/cgroup/memory.current")
	peak, errPeak := readUint64File("/sys/fs/cgroup/memory.peak")
	peakStatus := "unavailable"
	if errPeak == nil && peak > 0 {
		peakStatus = "cgroup_v2_memory_peak"
	} else if p1, errP1 := readUint64File("/sys/fs/cgroup/memory/memory.max_usage_in_bytes"); errP1 == nil && p1 > 0 {
		peak = p1
		peakStatus = "cgroup_v1_max_usage"
	} else {
		peak = 0
	}
	source := "cgroup-v2"

	if errLim != nil || errCur != nil || limit == 0 {
		source = "proc-meminfo"
		limit, curr = readProcMemInfo()
	} else {
		// Exclude reclaimable page cache (inactive_file) from cgroup-v2 working set
		if inactiveFile := readCgroupInactiveFile("/sys/fs/cgroup/memory.stat"); inactiveFile > 0 && curr > inactiveFile {
			curr -= inactiveFile
		}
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
		PeakStatus:    peakStatus,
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
	var usageUsec, nrThrottled, throttledUsec uint64
	if b, err := os.ReadFile("/sys/fs/cgroup/cpu.stat"); err == nil {
		for _, line := range strings.Split(string(b), "\n") {
			fields := strings.Fields(line)
			if len(fields) != 2 {
				continue
			}
			switch fields[0] {
			case "usage_usec":
				usageUsec, _ = strconv.ParseUint(fields[1], 10, 64)
			case "nr_throttled":
				nrThrottled, _ = strconv.ParseUint(fields[1], 10, 64)
			case "throttled_usec":
				throttledUsec, _ = strconv.ParseUint(fields[1], 10, 64)
			}
		}
	}
	return models.CPUMetrics{
		QuotaRaw:      raw,
		CoresLimit:    cores,
		UsageUsec:     usageUsec,
		NrThrottled:   nrThrottled,
		ThrottledUsec: throttledUsec,
	}
}

func readCgroupInactiveFile(path string) uint64 {
	b, err := os.ReadFile(path)
	if err != nil {
		return 0
	}
	for _, line := range strings.Split(string(b), "\n") {
		fields := strings.Fields(line)
		if len(fields) == 2 && fields[0] == "inactive_file" {
			v, _ := strconv.ParseUint(fields[1], 10, 64)
			return v
		}
	}
	return 0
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
		return models.ComponentHealth{Name: "etcd", Status: "healthy", Role: "dcs", Detail: "etcd3 healthy (1-member)", Port: 2379}
	}
	return models.ComponentHealth{Name: "etcd", Status: "degraded", Detail: fmt.Sprintf("http %d", resp.StatusCode), Port: 2379}
}

func (s *Supervisor) CheckDCSProxy(ctx context.Context) bool {
	req, _ := http.NewRequestWithContext(ctx, http.MethodGet, s.cfg.EtcdProxyURL+"/health", nil)
	resp, err := s.httpClient.Do(req)
	if err != nil {
		return false
	}
	resp.Body.Close()
	return resp.StatusCode == http.StatusOK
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
		return models.ComponentHealth{Name: "haproxy", Status: "healthy", Role: "router", Detail: "writer :6432 / reader :6433", Port: 6432}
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
		return models.ComponentHealth{Name: "toxiproxy", Status: "healthy", Role: "fault-proxy", Detail: "pg :15432 / dcs :12379", Port: 15432}
	}
	return models.ComponentHealth{Name: "toxiproxy", Status: "degraded", Detail: fmt.Sprintf("http %d", resp.StatusCode), Port: 15432}
}

func (s *Supervisor) StartService(serviceName string) error {
	if !isAllowedService(serviceName) {
		return fmt.Errorf("disallowed service: %s", serviceName)
	}
	return exec.Command("s6-svc", "-u", "/run/service/"+serviceName).Run()
}

func (s *Supervisor) SuppressRestart(serviceName string) error {
	if !isAllowedService(serviceName) {
		return fmt.Errorf("disallowed service: %s", serviceName)
	}
	return exec.Command("s6-svc", "-o", "/run/service/"+serviceName).Run()
}

// KillPrimaryProcessGroup simulates an unexpected primary crash using deterministic
// PIDs from s6-svstat and postmaster.pid plus verified child ancestry (never cmdline substrings).
func (s *Supervisor) KillPrimaryProcessGroup(node string) error {
	var svc, postmasterPidFile string
	switch node {
	case "pg-a":
		svc = "patroni-a"
		postmasterPidFile = "/var/lib/postgresql/data-a/postmaster.pid"
	case "pg-b":
		svc = "patroni-b"
		postmasterPidFile = "/var/lib/postgresql/data-b/postmaster.pid"
	default:
		return fmt.Errorf("invalid node: %s", node)
	}

	pidSet := make(map[int]struct{})
	selfPID := os.Getpid()
	myUID := os.Getuid()

	if svPid, err := readS6ServicePID(svc); err == nil && svPid > 1 && svPid != selfPID {
		pidSet[svPid] = struct{}{}
		for _, c := range findDirectChildren(svPid, myUID) {
			if c != selfPID {
				pidSet[c] = struct{}{}
			}
		}
	}
	if pgPid, err := readPostmasterPID(postmasterPidFile); err == nil && pgPid > 1 && pgPid != selfPID {
		pidSet[pgPid] = struct{}{}
		for _, c := range findDirectChildren(pgPid, myUID) {
			if c != selfPID {
				pidSet[c] = struct{}{}
			}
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
	return parseS6ServicePID(string(out))
}

func parseS6ServicePID(out string) (int, error) {
	idx := strings.Index(out, "(pid ")
	if idx < 0 {
		return 0, fmt.Errorf("service not up: %s", strings.TrimSpace(out))
	}
	rest := out[idx+5:]
	end := strings.IndexByte(rest, ')')
	if end < 0 {
		return 0, fmt.Errorf("malformed s6-svstat: %s", strings.TrimSpace(out))
	}
	return strconv.Atoi(strings.TrimSpace(rest[:end]))
}

func readPostmasterPID(path string) (int, error) {
	b, err := os.ReadFile(path)
	if err != nil {
		return 0, err
	}
	return parsePostmasterPID(string(b))
}

func parsePostmasterPID(content string) (int, error) {
	lines := strings.SplitN(content, "\n", 2)
	if len(lines) == 0 {
		return 0, fmt.Errorf("empty postmaster.pid")
	}
	return strconv.Atoi(strings.TrimSpace(lines[0]))
}

func findDirectChildren(parentPID int, expectedUID int) []int {
	entries, err := os.ReadDir("/proc")
	if err != nil {
		return nil
	}
	var children []int
	for _, e := range entries {
		if !e.IsDir() {
			continue
		}
		pid, err := strconv.Atoi(e.Name())
		if err != nil || pid <= 1 || pid == parentPID {
			continue
		}
		statBytes, err := os.ReadFile(filepath.Join("/proc", e.Name(), "stat"))
		if err != nil {
			continue
		}
		ppid, ok := parseProcPPID(string(statBytes))
		if !ok || ppid != parentPID {
			continue
		}
		if fi, err := os.Stat(filepath.Join("/proc", e.Name())); err == nil {
			if st, ok := fi.Sys().(*syscall.Stat_t); ok && int(st.Uid) != expectedUID {
				continue
			}
		}
		children = append(children, pid)
	}
	return children
}

func parseProcPPID(stat string) (int, bool) {
	rp := strings.LastIndexByte(stat, ')')
	if rp < 0 || rp+2 >= len(stat) {
		return 0, false
	}
	fields := strings.Fields(stat[rp+2:])
	if len(fields) < 2 {
		return 0, false
	}
	ppid, err := strconv.Atoi(fields[1])
	if err != nil {
		return 0, false
	}
	return ppid, true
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

func (s *Supervisor) EnsureToxiproxies(ctx context.Context) error {
	if err := s.ensureSingleProxy(ctx, "pg", "127.0.0.1:15432", "127.0.0.1:6432"); err != nil {
		return err
	}
	return s.ensureSingleProxy(ctx, "dcs", "127.0.0.1:12379", "127.0.0.1:2379")
}

func (s *Supervisor) ensureSingleProxy(ctx context.Context, name, listen, upstream string) error {
	req, _ := http.NewRequestWithContext(ctx, http.MethodGet, s.cfg.ToxiproxyURL+"/proxies/"+name, nil)
	resp, err := s.httpClient.Do(req)
	if err == nil {
		resp.Body.Close()
		if resp.StatusCode == http.StatusOK {
			return s.setProxyEnabled(ctx, name, true)
		}
	}
	payload, _ := json.Marshal(map[string]any{
		"name":     name,
		"listen":   listen,
		"upstream": upstream,
		"enabled":  true,
	})
	req2, _ := http.NewRequestWithContext(ctx, http.MethodPost, s.cfg.ToxiproxyURL+"/proxies", bytes.NewReader(payload))
	req2.Header.Set("Content-Type", "application/json")
	resp2, err := s.httpClient.Do(req2)
	if err != nil {
		return err
	}
	defer resp2.Body.Close()
	if resp2.StatusCode >= 300 {
		return fmt.Errorf("toxiproxy create %s returned %d", name, resp2.StatusCode)
	}
	return nil
}

func (s *Supervisor) DisableToxiproxy(ctx context.Context) error {
	return s.setProxyEnabled(ctx, "pg", false)
}

func (s *Supervisor) EnableToxiproxy(ctx context.Context) error {
	return s.setProxyEnabled(ctx, "pg", true)
}

func (s *Supervisor) DisableDCSProxy(ctx context.Context) error {
	return s.setProxyEnabled(ctx, "dcs", false)
}

func (s *Supervisor) EnableDCSProxy(ctx context.Context) error {
	return s.setProxyEnabled(ctx, "dcs", true)
}

func (s *Supervisor) setProxyEnabled(ctx context.Context, name string, enabled bool) error {
	payload, _ := json.Marshal(map[string]bool{"enabled": enabled})
	req, _ := http.NewRequestWithContext(ctx, http.MethodPost, s.cfg.ToxiproxyURL+"/proxies/"+name, bytes.NewReader(payload))
	req.Header.Set("Content-Type", "application/json")
	resp, err := s.httpClient.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 300 {
		return fmt.Errorf("toxiproxy update %s returned %d", name, resp.StatusCode)
	}
	return nil
}

func (s *Supervisor) AddLatencyToxic(ctx context.Context, latencyMs int) error {
	return s.addLatency(ctx, "pg", "latency_down", latencyMs)
}

func (s *Supervisor) AddDCSLatencyToxic(ctx context.Context, latencyMs int) error {
	return s.addLatency(ctx, "dcs", "dcs_latency", latencyMs)
}

func (s *Supervisor) addLatency(ctx context.Context, proxy, toxicName string, latencyMs int) error {
	_ = s.clearToxic(ctx, proxy, toxicName)
	payload, _ := json.Marshal(map[string]any{
		"name":     toxicName,
		"type":     "latency",
		"stream":   "downstream",
		"toxicity": 1.0,
		"attributes": map[string]int{
			"latency": latencyMs,
			"jitter":  latencyMs / 5,
		},
	})
	req, _ := http.NewRequestWithContext(ctx, http.MethodPost, s.cfg.ToxiproxyURL+"/proxies/"+proxy+"/toxics", bytes.NewReader(payload))
	req.Header.Set("Content-Type", "application/json")
	resp, err := s.httpClient.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 300 {
		return fmt.Errorf("toxiproxy add toxic %s returned %d", toxicName, resp.StatusCode)
	}
	return nil
}

func (s *Supervisor) ClearToxics(ctx context.Context) error {
	_ = s.clearToxic(ctx, "pg", "latency_down")
	_ = s.clearToxic(ctx, "dcs", "dcs_latency")
	return nil
}

func (s *Supervisor) clearToxic(ctx context.Context, proxy, toxicName string) error {
	req, _ := http.NewRequestWithContext(ctx, http.MethodDelete, s.cfg.ToxiproxyURL+"/proxies/"+proxy+"/toxics/"+toxicName, nil)
	resp, err := s.httpClient.Do(req)
	if err != nil {
		return err
	}
	resp.Body.Close()
	return nil
}

// ProbeNodeWritable directly probes a specific PostgreSQL instance (5432 or 5433)
// to verify recovery state and whether it accepts writes.
func (s *Supervisor) ProbeNodeWritable(ctx context.Context, port int) (inRecovery bool, writable bool, err error) {
	if s.cfg.PGSuperPassword == "" {
		return false, false, fmt.Errorf("superuser password not set")
	}
	dsn := fmt.Sprintf("postgres://postgres:%s@127.0.0.1:%d/postgres?sslmode=disable&connect_timeout=2", s.cfg.PGSuperPassword, port)
	conn, err := pgx.Connect(ctx, dsn)
	if err != nil {
		return false, false, err
	}
	defer conn.Close(ctx)
	if err := conn.QueryRow(ctx, "SELECT pg_is_in_recovery()").Scan(&inRecovery); err != nil {
		return false, false, err
	}
	return inRecovery, !inRecovery, nil
}

// ProbeNodeWriteRejected verifies that a standby/demoted PostgreSQL node rejects writes with SQLSTATE 25006.
func (s *Supervisor) ProbeNodeWriteRejected(ctx context.Context, port int) (bool, error) {
	if s.cfg.PGSuperPassword == "" {
		return false, fmt.Errorf("superuser password not set")
	}
	dsn := fmt.Sprintf("postgres://postgres:%s@127.0.0.1:%d/postgres?sslmode=disable&connect_timeout=2", s.cfg.PGSuperPassword, port)
	conn, err := pgx.Connect(ctx, dsn)
	if err != nil {
		return false, err
	}
	defer conn.Close(ctx)
	var inRec bool
	if err := conn.QueryRow(ctx, "SELECT pg_is_in_recovery()").Scan(&inRec); err != nil {
		return false, err
	}
	if !inRec {
		return false, nil
	}
	_, wErr := conn.Exec(ctx, "CREATE TEMP TABLE _fc_demote_probe(x int)")
	if wErr == nil {
		return false, nil
	}
	var pgErr *pgconn.PgError
	if errors.As(wErr, &pgErr) && pgErr.Code == "25006" {
		return true, nil
	}
	return false, fmt.Errorf("standby :%d returned non-25006 error: %w", port, wErr)
}

type HAProxyNodeStat struct {
	ActiveConns int
	Status      string
}

func (s *Supervisor) QueryHAProxyPrimaryStats(ctx context.Context) (map[string]HAProxyNodeStat, error) {
	req, _ := http.NewRequestWithContext(ctx, http.MethodGet, s.cfg.HAProxyStatsURL, nil)
	resp, err := s.httpClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 65536))
	if err != nil {
		return nil, err
	}
	return parseHAProxyPrimaryCSV(string(body)), nil
}

func parseHAProxyPrimaryCSV(csvText string) map[string]HAProxyNodeStat {
	res := make(map[string]HAProxyNodeStat)
	for _, line := range strings.Split(csvText, "\n") {
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		cols := strings.Split(line, ",")
		// HAProxy CSV: 0=pxname, 1=svname, 4=scur, 17=status
		if len(cols) < 18 {
			continue
		}
		if cols[0] == "postgres_primary" && (cols[1] == "pg-a" || cols[1] == "pg-b") {
			scur, _ := strconv.Atoi(cols[4])
			res[cols[1]] = HAProxyNodeStat{
				ActiveConns: scur,
				Status:      cols[17],
			}
		}
	}
	return res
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
