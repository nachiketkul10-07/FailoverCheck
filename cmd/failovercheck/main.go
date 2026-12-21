package main

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"failovercheck/internal/api"
	"failovercheck/internal/cluster"
	"failovercheck/internal/config"
	"failovercheck/internal/runner"
)

func main() {
	logger := slog.New(slog.NewJSONHandler(os.Stdout, &slog.HandlerOptions{Level: slog.LevelInfo}))
	cfg := config.Load()

	sup := cluster.NewSupervisor(cfg)
	mgr := cluster.NewManager(cfg, sup, logger)
	orch := runner.NewOrchestrator(cfg, mgr, logger)
	srv := api.NewServer(cfg, mgr, orch, logger)

	rootCtx, cancel := context.WithCancel(context.Background())
	defer cancel()

	// Start cluster bootstrap asynchronously so /health/live responds immediately
	mgr.BootstrapAsync(rootCtx)

	httpServer := &http.Server{
		Addr:              "0.0.0.0:" + cfg.Port,
		Handler:           srv.Handler(),
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       15 * time.Second,
		WriteTimeout:      30 * time.Second,
		IdleTimeout:       60 * time.Second,
	}

	go func() {
		logger.Info("FailoverCheck API listening", "addr", httpServer.Addr, "boot_id", cfg.BootID)
		if err := httpServer.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			logger.Error("http server error", "error", err)
			os.Exit(1)
		}
	}()

	sigCh := make(chan os.Signal, 1)
	signal.Notify(sigCh, syscall.SIGINT, syscall.SIGTERM)
	<-sigCh
	logger.Info("shutting down gracefully")
	cancel()

	shutCtx, shutCancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer shutCancel()
	_ = httpServer.Shutdown(shutCtx)
	if pool := mgr.Pool(); pool != nil {
		pool.Close()
	}
}
