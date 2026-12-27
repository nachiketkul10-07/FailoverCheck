package agent

import (
	"context"
	"log/slog"
	"os"
	"runtime"
	"time"

	"failovercheck/internal/agentclient"
	"failovercheck/internal/target"
)

func RunDaemon(ctx context.Context, cfg Config, logger *slog.Logger) error {
	client := agentclient.New(cfg.CloudAPIURL, cfg.AgentToken)
	state, err := LoadState(cfg.StatePath)
	if err != nil {
		logger.Warn("failed to load persistent state, starting fresh", "err", err)
	}

	hostname, _ := os.Hostname()
	osArch := runtime.GOOS + "/" + runtime.GOARCH

	// Flush any pending completions from before a restart
	for jobID, req := range state.ListPending() {
		if err := client.CompleteJob(ctx, jobID, req); err == nil {
			_ = state.RemovePending(jobID)
			logger.Info("flushed pending completion after restart", "job_id", jobID)
		}
	}

	pollInterval := time.Duration(cfg.PollIntervalS) * time.Second
	lastDiscovery := time.Time{}

	for {
		if ctx.Err() != nil {
			return ctx.Err()
		}

		snap := target.Discover(ctx, cfg.Target)
		if err := client.Heartbeat(ctx, Version, hostname, osArch, snap.Capabilities); err != nil {
			logger.Warn("heartbeat failed", "err", err)
		}
		if time.Since(lastDiscovery) >= 30*time.Second {
			if err := client.UploadDiscovery(ctx, snap); err != nil {
				logger.Warn("discovery upload failed", "err", err)
			} else {
				lastDiscovery = time.Now()
			}
		}

		job, err := client.ClaimJob(ctx)
		if err != nil {
			logger.Warn("job claim failed", "err", err)
		} else if job != nil {
			logger.Info("claimed job", "job_id", job.ID, "scenario", job.ScenarioID)
			res := ExecuteJob(ctx, cfg, *job, func(ev agentclient.JobEvent) {
				_ = client.PostEvents(ctx, job.ID, job.LeaseToken, []agentclient.JobEvent{ev})
			})

			var repMeta *agentclient.ReportMetadata
			if len(res.JSONReport) > 0 {
				r2JSON, errJ := client.UploadReport(ctx, job.ID, job.LeaseToken, "json", res.JSONReport)
				r2HTML, _ := client.UploadReport(ctx, job.ID, job.LeaseToken, "html", res.HTMLReport)
				r2JUnit, _ := client.UploadReport(ctx, job.ID, job.LeaseToken, "junit", res.JUnitReport)
				if errJ == nil {
					var rtoPtr *int64
					rtoStatus := "unavailable"
					var availPtr *float64
					if res.Run != nil && res.Run.RTO != nil {
						rtoStatus = res.Run.RTO.RTOStatus
						if rtoStatus == "measured" {
							v := res.Run.RTO.TotalRTOMs
							rtoPtr = &v
						}
						av := res.Run.RTO.AvailabilityPct
						availPtr = &av
					}
					repMeta = &agentclient.ReportMetadata{
						R2KeyJSON:       r2JSON,
						R2KeyHTML:       r2HTML,
						R2KeyJUnit:      r2JUnit,
						ChecksumSHA256:  res.Checksum,
						SizeBytes:       len(res.JSONReport) + len(res.HTMLReport) + len(res.JUnitReport),
						RTOMs:           rtoPtr,
						RTOStatus:       rtoStatus,
						AvailabilityPct: availPtr,
					}
				}
			}

			comp := agentclient.CompleteRequest{
				LeaseToken:   job.LeaseToken,
				Status:       res.Status,
				ErrorMessage: res.ErrorMessage,
				Report:       repMeta,
			}
			_ = state.SavePending(job.ID, comp)
			if err := client.CompleteJob(ctx, job.ID, comp); err != nil {
				logger.Error("complete job failed; persisted for retry", "job_id", job.ID, "err", err)
			} else {
				_ = state.RemovePending(job.ID)
				logger.Info("job completed", "job_id", job.ID, "status", res.Status)
			}
		}

		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(pollInterval):
		}
	}
}
