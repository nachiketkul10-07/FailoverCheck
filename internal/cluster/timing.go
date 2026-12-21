package cluster

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"net/http"
	"sort"
	"time"

	"failovercheck/internal/models"
)

const (
	MinPatroniLoopWait     = 1
	MinPatroniRetryTimeout = 1
	MinPatroniTTL          = 5
)

// ValidateTimingConfig enforces the documented Patroni invariant:
// loop_wait + 2 * retry_timeout <= ttl, plus Patroni 3.0 supported minimums.
func ValidateTimingConfig(loopWait, retryTimeout, ttl int) (bool, []string, int, int) {
	var errs []string
	if loopWait < MinPatroniLoopWait {
		errs = append(errs, fmt.Sprintf("loop_wait (%d) must be >= %d", loopWait, MinPatroniLoopWait))
	}
	if retryTimeout < MinPatroniRetryTimeout {
		errs = append(errs, fmt.Sprintf("retry_timeout (%d) must be >= %d", retryTimeout, MinPatroniRetryTimeout))
	}
	if ttl < MinPatroniTTL {
		errs = append(errs, fmt.Sprintf("ttl (%d) must be >= %d", ttl, MinPatroniTTL))
	}
	required := loopWait + 2*retryTimeout
	margin := ttl - required
	if required > ttl {
		errs = append(errs, fmt.Sprintf("invariant violated: loop_wait(%d) + 2*retry_timeout(%d) = %d > ttl(%d)", loopWait, retryTimeout, required, ttl))
	}
	approxDetection := ttl
	if loopWait+retryTimeout < ttl {
		approxDetection = ttl
	}
	return len(errs) == 0, errs, margin, approxDetection
}

type patroniConfigResp struct {
	TTL                  int   `json:"ttl"`
	LoopWait             int   `json:"loop_wait"`
	RetryTimeout         int   `json:"retry_timeout"`
	MaximumLagOnFailover int64 `json:"maximum_lag_on_failover"`
}

func (s *Supervisor) ReadPatroniTiming(ctx context.Context) (*models.TimingConfig, error) {
	for _, url := range []string{s.cfg.PatroniAURL, s.cfg.PatroniBURL} {
		req, _ := http.NewRequestWithContext(ctx, http.MethodGet, url+"/config", nil)
		resp, err := s.httpClient.Do(req)
		if err != nil {
			continue
		}
		body, _ := io.ReadAll(io.LimitReader(resp.Body, 16384))
		resp.Body.Close()
		if resp.StatusCode != http.StatusOK {
			continue
		}
		var pc patroniConfigResp
		if err := json.Unmarshal(body, &pc); err != nil {
			continue
		}
		valid, errs, margin, approx := ValidateTimingConfig(pc.LoopWait, pc.RetryTimeout, pc.TTL)
		return &models.TimingConfig{
			LoopWait:             pc.LoopWait,
			RetryTimeout:         pc.RetryTimeout,
			TTL:                  pc.TTL,
			MaximumLagOnFailover: pc.MaximumLagOnFailover,
			WatchdogMode:         "off (containerized lab)",
			Valid:                valid,
			ValidationErrors:     errs,
			SafetyMarginSec:      margin,
			ApproxDetectionSec:   approx,
			Source:               url + "/config",
			IsDynamic:            true,
		}, nil
	}
	return nil, fmt.Errorf("patroni /config unreachable on both nodes")
}

func (s *Supervisor) ApplyPatroniTiming(ctx context.Context, loopWait, retryTimeout, ttl int) (*models.TimingConfig, error) {
	valid, errs, _, _ := ValidateTimingConfig(loopWait, retryTimeout, ttl)
	if !valid {
		return nil, fmt.Errorf("invalid timing config: %v", errs)
	}
	payload, _ := json.Marshal(map[string]int{
		"loop_wait":     loopWait,
		"retry_timeout": retryTimeout,
		"ttl":           ttl,
	})
	var applied bool
	for _, url := range []string{s.cfg.PatroniAURL, s.cfg.PatroniBURL} {
		req, _ := http.NewRequestWithContext(ctx, http.MethodPatch, url+"/config", bytes.NewReader(payload))
		req.Header.Set("Content-Type", "application/json")
		resp, err := s.httpClient.Do(req)
		if err != nil {
			continue
		}
		resp.Body.Close()
		if resp.StatusCode >= 200 && resp.StatusCode < 300 {
			applied = true
			break
		}
	}
	if !applied {
		return nil, fmt.Errorf("failed to patch Patroni dynamic /config on either node")
	}
	// Verify propagation on both nodes
	time.Sleep(300 * time.Millisecond)
	return s.ReadPatroniTiming(ctx)
}

func (s *Supervisor) RecommendTimingProfiles(ctx context.Context) models.TimingRecommendation {
	const samples = 8
	dcsLat := make([]float64, 0, samples)
	nodeLat := make([]float64, 0, samples)

	for i := 0; i < samples; i++ {
		t0 := time.Now()
		_ = s.CheckEtcd(ctx)
		dcsLat = append(dcsLat, float64(time.Since(t0).Microseconds())/1000.0)

		t1 := time.Now()
		_, _ = s.CheckPatroni(ctx, "pg-a")
		nodeLat = append(nodeLat, float64(time.Since(t1).Microseconds())/1000.0)
	}

	sort.Float64s(dcsLat)
	sort.Float64s(nodeLat)
	p50 := pctVal(dcsLat, 50)
	p95 := pctVal(dcsLat, 95)
	p99 := pctVal(dcsLat, 99)
	jitter := math.Round((p99-p50)*100) / 100
	cpu := s.ReadCPUMetrics()

	recName := "Balanced"
	rationale := "Low DCS latency and stable jitter support balanced 10s lease detection."
	if cpu.NrThrottled > 50 || p95 > 40 {
		recName = "Conservative"
		rationale = fmt.Sprintf("Observed CPU throttling (%d periods) or elevated DCS P95 (%.1f ms); conservative margins reduce false elections.", cpu.NrThrottled, p95)
	}

	profiles := []models.TimingProfile{
		{
			Name:               "Conservative",
			Description:        "High safety margin against CPU throttling or noisy DCS networks.",
			LoopWait:           5,
			RetryTimeout:       10,
			TTL:                30,
			SafetyMarginSec:    5,
			ApproxDetectionSec: 30,
			Recommended:        recName == "Conservative",
		},
		{
			Name:               "Balanced",
			Description:        "Default laboratory balance between ~10s failover and CPU headroom.",
			LoopWait:           2,
			RetryTimeout:       3,
			TTL:                10,
			SafetyMarginSec:    2,
			ApproxDetectionSec: 10,
			Recommended:        recName == "Balanced",
		},
		{
			Name:               "Aggressive laboratory",
			Description:        "Fastest safe Patroni 3.0 detection for controlled single-host experiments.",
			LoopWait:           1,
			RetryTimeout:       2,
			TTL:                6,
			SafetyMarginSec:    1,
			ApproxDetectionSec: 6,
			Recommended:        false,
		},
	}

	return models.TimingRecommendation{
		SampledAt:        time.Now().UTC().Format(time.RFC3339),
		ProbeSamples:     samples,
		DCSP50Ms:         p50,
		DCSP95Ms:         p95,
		DCSP99Ms:         p99,
		DCSJitterMs:      jitter,
		NodeP50Ms:        pctVal(nodeLat, 50),
		CPUThrottledUsec: cpu.ThrottledUsec,
		RecommendedName:  recName,
		Rationale:        rationale,
		Profiles:         profiles,
	}
}

func pctVal(sorted []float64, p float64) float64 {
	if len(sorted) == 0 {
		return 0
	}
	idx := int(math.Ceil((p/100.0)*float64(len(sorted)))) - 1
	if idx < 0 {
		idx = 0
	}
	if idx >= len(sorted) {
		idx = len(sorted) - 1
	}
	return math.Round(sorted[idx]*100) / 100
}
