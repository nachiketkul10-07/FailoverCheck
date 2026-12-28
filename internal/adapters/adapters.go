package adapters

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"time"
)

var safeUnitPattern = regexp.MustCompile(`^[a-zA-Z0-9._@-]+$`)

// PatroniAdapter performs allowlisted Patroni REST API calls (switchover only).
type PatroniAdapter struct {
	Client *http.Client
}

func NewPatroniAdapter() *PatroniAdapter {
	return &PatroniAdapter{Client: &http.Client{Timeout: 6 * time.Second}}
}

func (p *PatroniAdapter) Switchover(ctx context.Context, patroniBaseURL, leaderName, candidateName string) error {
	base := strings.TrimRight(patroniBaseURL, "/")
	if leaderName == "" {
		creq, err := http.NewRequestWithContext(ctx, http.MethodGet, base+"/cluster", nil)
		if err != nil {
			return err
		}
		cresp, err := p.Client.Do(creq)
		if err != nil {
			return err
		}
		var cluster struct {
			Members []struct {
				Name string `json:"name"`
				Role string `json:"role"`
			} `json:"members"`
		}
		decErr := json.NewDecoder(cresp.Body).Decode(&cluster)
		_ = cresp.Body.Close()
		if decErr == nil {
			for _, m := range cluster.Members {
				if m.Role == "leader" || m.Role == "primary" {
					leaderName = m.Name
					break
				}
			}
		}
	}
	bodyMap := map[string]string{"leader": leaderName}
	if candidateName != "" {
		bodyMap["candidate"] = candidateName
	}
	payload, _ := json.Marshal(bodyMap)
	url := base + "/switchover"
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, url, bytes.NewReader(payload))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := p.Client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 300 {
		return fmt.Errorf("patroni switchover returned HTTP %d", resp.StatusCode)
	}
	return nil
}

// RestrictedSystemdAdapter executes ONLY allowlisted systemctl stop/start
// on an explicitly configured staging PostgreSQL/Patroni unit.
// Arbitrary shell commands are strictly forbidden.
type RestrictedSystemdAdapter struct {
	AllowedUnit string
	Enabled     bool
}

func ValidateUnitName(unit string) error {
	if !safeUnitPattern.MatchString(unit) {
		return fmt.Errorf("invalid systemd unit name %q", unit)
	}
	return nil
}

func (s *RestrictedSystemdAdapter) StopPrimary(ctx context.Context) error {
	return s.runSystemctl(ctx, "stop")
}

func (s *RestrictedSystemdAdapter) StartPrimary(ctx context.Context) error {
	return s.runSystemctl(ctx, "start")
}

func (s *RestrictedSystemdAdapter) runSystemctl(ctx context.Context, action string) error {
	if !s.Enabled {
		return fmt.Errorf("privileged failover adapter is disabled in agent configuration")
	}
	if action != "stop" && action != "start" {
		return fmt.Errorf("disallowed systemctl action %q", action)
	}
	if err := ValidateUnitName(s.AllowedUnit); err != nil {
		return err
	}
	if s.AllowedUnit == "patroni-a" || s.AllowedUnit == "patroni-b" {
		svcDir := filepath.Join("/run/service", s.AllowedUnit)
		if info, statErr := os.Stat(svcDir); statErr == nil && info.IsDir() {
			flag := "-d"
			if action == "start" {
				flag = "-u"
			}
			cmd := exec.CommandContext(ctx, "s6-svc", flag, svcDir)
			out, err := cmd.CombinedOutput()
			if err != nil {
				return fmt.Errorf("s6-svc %s %s failed: %w (%s)", flag, svcDir, err, strings.TrimSpace(string(out)))
			}
			return nil
		}
	}
	cmd := exec.CommandContext(ctx, "sudo", "-n", "systemctl", action, s.AllowedUnit)
	out, err := cmd.CombinedOutput()
	if err != nil {
		return fmt.Errorf("systemctl %s %s failed: %w (%s)", action, s.AllowedUnit, err, strings.TrimSpace(string(out)))
	}
	return nil
}

// ToxiproxyAdapter controls configured Toxiproxy proxies for network fault tests.
type ToxiproxyAdapter struct {
	BaseURL string
	Client  *http.Client
}

func NewToxiproxyAdapter(baseURL string) *ToxiproxyAdapter {
	return &ToxiproxyAdapter{
		BaseURL: strings.TrimRight(baseURL, "/"),
		Client:  &http.Client{Timeout: 4 * time.Second},
	}
}

func (t *ToxiproxyAdapter) SetEnabled(ctx context.Context, proxyName string, enabled bool) error {
	if t.BaseURL == "" || proxyName == "" {
		return fmt.Errorf("toxiproxy not configured")
	}
	body, _ := json.Marshal(map[string]bool{"enabled": enabled})
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, fmt.Sprintf("%s/proxies/%s", t.BaseURL, proxyName), bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := t.Client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 300 {
		return fmt.Errorf("toxiproxy proxy %s update returned HTTP %d", proxyName, resp.StatusCode)
	}
	return nil
}

func (t *ToxiproxyAdapter) AddLatency(ctx context.Context, proxyName string, latencyMs int) error {
	body, _ := json.Marshal(map[string]any{
		"name":       "fc_latency",
		"type":       "latency",
		"stream":     "downstream",
		"toxicity":   1.0,
		"attributes": map[string]int{"latency": latencyMs, "jitter": 10},
	})
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, fmt.Sprintf("%s/proxies/%s/toxics", t.BaseURL, proxyName), bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := t.Client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 300 {
		return fmt.Errorf("toxiproxy add latency returned HTTP %d", resp.StatusCode)
	}
	return nil
}

func (t *ToxiproxyAdapter) RemoveLatency(ctx context.Context, proxyName string) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodDelete, fmt.Sprintf("%s/proxies/%s/toxics/fc_latency", t.BaseURL, proxyName), nil)
	if err != nil {
		return err
	}
	resp, err := t.Client.Do(req)
	if err != nil {
		return err
	}
	resp.Body.Close()
	return nil
}
