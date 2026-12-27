package main

import (
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"log/slog"
	"os"
	"os/signal"
	"runtime"
	"syscall"

	"failovercheck/internal/agent"
	"failovercheck/internal/agentclient"
	"failovercheck/internal/target"
)

func main() {
	if len(os.Args) < 2 {
		usage()
		os.Exit(2)
	}

	sub := os.Args[1]
	switch sub {
	case "version":
		fmt.Printf("fc-agent %s (%s/%s)\n", agent.Version, runtime.GOOS, runtime.GOARCH)
	case "enroll":
		fs := flag.NewFlagSet("enroll", flag.ExitOnError)
		cfgPath := fs.String("config", "/etc/failovercheck/agent.json", "Path to agent config")
		cloudURL := fs.String("cloud", "", "Cloudflare Worker API URL")
		code := fs.String("code", "", "One-time enrollment code (fce_...)")
		_ = fs.Parse(os.Args[2:])
		if *code == "" {
			fmt.Fprintln(os.Stderr, "error: --code is required")
			os.Exit(2)
		}
		cfg, err := agent.LoadConfig(*cfgPath)
		if err != nil {
			cfg = agent.Config{PollIntervalS: 5, StatePath: "/var/lib/failovercheck/state.json"}
		}
		if *cloudURL != "" {
			cfg.CloudAPIURL = *cloudURL
		}
		if cfg.CloudAPIURL == "" {
			fmt.Fprintln(os.Stderr, "error: --cloud or cloud_api_url in config is required")
			os.Exit(2)
		}
		hostname, _ := os.Hostname()
		c := agentclient.New(cfg.CloudAPIURL, "")
		res, err := c.Enroll(context.Background(), *code, hostname, runtime.GOOS+"/"+runtime.GOARCH, agent.Version)
		if err != nil {
			fmt.Fprintf(os.Stderr, "enrollment failed: %v\n", err)
			os.Exit(1)
		}
		cfg.AgentID = res.AgentID
		cfg.TeamID = res.TeamID
		cfg.EnvironmentID = res.EnvironmentID
		cfg.AgentToken = res.AgentToken
		if err := agent.SaveConfig(*cfgPath, cfg); err != nil {
			fmt.Fprintf(os.Stderr, "failed to save config: %v\n", err)
			os.Exit(1)
		}
		fmt.Printf("Enrolled agent %s for team %s (env %s). Config saved with 0600 permissions.\n", res.AgentID, res.TeamID, res.EnvironmentID)

	case "discover":
		fs := flag.NewFlagSet("discover", flag.ExitOnError)
		cfgPath := fs.String("config", "/etc/failovercheck/agent.json", "Path to agent config")
		_ = fs.Parse(os.Args[2:])
		cfg, err := agent.LoadConfig(*cfgPath)
		if err != nil {
			fmt.Fprintf(os.Stderr, "error: %v\n", err)
			os.Exit(1)
		}
		snap := target.Discover(context.Background(), cfg.Target)
		enc := json.NewEncoder(os.Stdout)
		enc.SetIndent("", "  ")
		_ = enc.Encode(snap)

	case "run":
		fs := flag.NewFlagSet("run", flag.ExitOnError)
		cfgPath := fs.String("config", "/etc/failovercheck/agent.json", "Path to agent config")
		_ = fs.Parse(os.Args[2:])
		cfg, err := agent.LoadConfig(*cfgPath)
		if err != nil {
			fmt.Fprintf(os.Stderr, "error: %v\n", err)
			os.Exit(1)
		}
		if cfg.CloudAPIURL == "" || cfg.AgentToken == "" {
			fmt.Fprintln(os.Stderr, "error: agent is not enrolled; run 'fc-agent enroll' first")
			os.Exit(1)
		}
		logger := slog.New(slog.NewJSONHandler(os.Stdout, &slog.HandlerOptions{Level: slog.LevelInfo}))
		ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
		defer stop()
		logger.Info("starting fc-agent daemon", "version", agent.Version, "agent_id", cfg.AgentID)
		if err := agent.RunDaemon(ctx, cfg, logger); err != nil && err != context.Canceled {
			logger.Error("agent daemon exited with error", "err", err)
			os.Exit(1)
		}

	default:
		usage()
		os.Exit(2)
	}
}

func usage() {
	fmt.Fprintln(os.Stderr, "Usage: fc-agent <enroll|discover|run|version> [flags]")
}
