package agent

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"

	"failovercheck/internal/target"
)

const Version = "1.0.0-agent"

type Config struct {
	CloudAPIURL        string              `json:"cloud_api_url"`
	AgentID            string              `json:"agent_id,omitempty"`
	TeamID             string              `json:"team_id,omitempty"`
	EnvironmentID      string              `json:"environment_id,omitempty"`
	AgentToken         string              `json:"agent_token,omitempty"`
	StatePath          string              `json:"state_path,omitempty"`
	PollIntervalS      int                 `json:"poll_interval_sec,omitempty"`
	DiscoveryIntervalS int                 `json:"discovery_interval_sec,omitempty"`
	Target             target.TargetConfig `json:"target"`
}

func LoadConfig(path string) (Config, error) {
	var cfg Config
	b, err := os.ReadFile(path)
	if err != nil {
		return cfg, fmt.Errorf("read agent config: %w", err)
	}
	if err := json.Unmarshal(b, &cfg); err != nil {
		return cfg, fmt.Errorf("parse agent config: %w", err)
	}
	if cfg.PollIntervalS <= 0 {
		cfg.PollIntervalS = 30
	}
	if cfg.DiscoveryIntervalS <= 0 {
		cfg.DiscoveryIntervalS = 300
	}
	if cfg.StatePath == "" {
		cfg.StatePath = "/var/lib/failovercheck/state.json"
	}
	return cfg, nil
}

func SaveConfig(path string, cfg Config) error {
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		return err
	}
	b, err := json.MarshalIndent(cfg, "", "  ")
	if err != nil {
		return err
	}
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, b, 0600); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}
