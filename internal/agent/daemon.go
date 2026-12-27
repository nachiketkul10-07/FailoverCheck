package agent

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"log/slog"
	"math/rand"
	"os"
	"runtime"
	"time"

	"failovercheck/internal/agentclient"
	"failovercheck/internal/target"
)

func snapshotHash(snap target.DiscoverySnapshot) string {
	snap.SampledAt = time.Time{}
	b, _ := json.Marshal(snap)
	sum := sha256.Sum256(b)
	return hex.EncodeToString(sum[:])
}

func nextBackoff(failures int, base, max time.Duration) time.Duration {
	if failures <= 0 {
		return base
	}
	shift := failures
	if shift > 6 {
		shift = 6
	}
	d := base * time.Duration(1<<shift)
	if d > max {
		d = max
	}
	// +/- 20% jitter to avoid synchronized reconnect bursts
	jitter := time.Duration(rand.Int63n(int64(d/5 + 1)))
	return d - d/10 + jitter
}

func RunDaemon(ctx context.Context, cfg Config, logger *slog.Logger) error {
	client := agentclient.New(cfg.CloudAPIURL, cfg.AgentToken)
	state, err := LoadState(cfg.StatePath)
	if err != nil {
		logger.Warn("failed to load persistent state, starting fresh", "err", err)
	}

	hostname, _ := os.Hostname()
	osArch := runtime.GOOS + "/" + runtime.GOARCH

	for jobID, req := range state.ListPending() {
		if err := client.CompleteJob(ctx, jobID, req); err == nil {
			_ = state.RemovePending(jobID)
			logger.Info("flushed pending completion after restart", "job_id", jobID)
		}
	}

	pollInterval := time.Duration(cfg.PollIntervalS) * time.Second
	if pollInterval <= 0 {
		pollInterval = 15 * time.Second
	}
	discoveryInterval := time.Duration(cfg.DiscoveryIntervalS) * time.Second
	if discoveryInterval <= 0 {
		discoveryInterval = 5 * time.Minute
	}

	var lastDiscovery time.Time
	var lastDiscHash string
	consecutiveFailures := 0

	for {
		if ctx.Err() != nil {
			return ctx.Err()
		}

		snap := target.Discover(ctx, cfg.Target)
		curHash := snapshotHash(snap)
		if curHash != lastDiscHash || time.Since(lastDiscovery) >= discoveryInterval {
			if err := client.UploadDiscovery(ctx, snap); err != nil {
				logger.Warn("discovery upload failed", "err", err)
			} else {
				lastDiscovery = time.Now()
				lastDiscHash = curHash
			}
		}

		// Combined heartbeat + job claim in 1 Worker request
		job, err := client.Poll(ctx, Version, hostname, osArch, snap.Capabilities)
		waitDur := pollInterval
		if err != nil {
			consecutiveFailures++
			waitDur = nextBackoff(consecutiveFailures, 2*time.Second, 60*time.Second)
			logger.Warn("poll failed; backing off", "err", err, "backoff", waitDur)
		} else {
			consecutiveFailures = 0
		}

		if job != nil {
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
		case <-time.After(waitDur):
		}
	}
}
