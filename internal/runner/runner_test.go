package runner

import (
	"testing"
	"time"

	"failovercheck/internal/workload"
)

func TestComputeRTOBreakdown_UnavailableWhenNoPostRecoveryWrite(t *testing.T) {
	t0 := time.Date(2026, 12, 26, 1, 0, 0, 0, time.UTC)
	st := stageTimings{
		faultAt:           t0,
		promotionMs:       1200,
		promotionVerified: true,
		haproxyMs:         1500,
		haproxyVerified:   true,
		firstReadMs:       3500,
		firstReadVerified: true,
	}
	res := workload.Result{
		TotalRequests:        10,
		ConfirmedWrites:      8,
		FirstRecoveryWriteAt: nil,
	}

	totalMs, rto := computeRTOBreakdown(st, res, t0.Add(10*time.Second))
	if totalMs != 0 || rto.TotalRTOMs != 0 {
		t.Fatalf("expected 0 TotalRTOMs when no post-recovery write succeeded, got totalMs=%d rto=%d", totalMs, rto.TotalRTOMs)
	}
	if rto.RTOStatus != "unavailable_no_post_recovery_write" {
		t.Fatalf("expected unavailable_no_post_recovery_write, got %q", rto.RTOStatus)
	}
	if rto.FirstSQLWriteStatus != "unavailable" || rto.FirstSQLWriteMs != 0 {
		t.Fatalf("expected unavailable write status without substituting read latency, got status=%q ms=%d", rto.FirstSQLWriteStatus, rto.FirstSQLWriteMs)
	}
	if rto.FirstSQLReadStatus != "measured" || rto.FirstSQLReadMs != 3500 {
		t.Fatalf("expected independent measured read latency 3500ms, got status=%q ms=%d", rto.FirstSQLReadStatus, rto.FirstSQLReadMs)
	}
}

func TestComputeRTOBreakdown_UnavailableWhenNoSQLRead(t *testing.T) {
	t0 := time.Date(2026, 12, 26, 1, 0, 0, 0, time.UTC)
	writeAt := t0.Add(4100 * time.Millisecond)
	st := stageTimings{
		faultAt:           t0,
		firstReadVerified: false,
	}
	res := workload.Result{
		TotalRequests:        5,
		ConfirmedWrites:      4,
		FirstRecoveryWriteAt: &writeAt,
	}

	totalMs, rto := computeRTOBreakdown(st, res, t0.Add(6*time.Second))
	if rto.FirstSQLReadStatus != "unavailable" || rto.FirstSQLReadMs != 0 {
		t.Fatalf("expected unavailable read status when no read observed, got status=%q ms=%d", rto.FirstSQLReadStatus, rto.FirstSQLReadMs)
	}
	if totalMs != 4100 || rto.FirstSQLWriteStatus != "measured" || rto.FirstSQLWriteMs != 4100 {
		t.Fatalf("expected independent write measurement 4100ms, got status=%q ms=%d", rto.FirstSQLWriteStatus, rto.FirstSQLWriteMs)
	}
}

func TestComputeRTOBreakdown_NoDuplicatedMilestoneDurations(t *testing.T) {
	t0 := time.Date(2026, 12, 26, 1, 0, 0, 0, time.UTC)
	writeAt := t0.Add(4850 * time.Millisecond)
	st := stageTimings{
		faultAt:           t0,
		promotionMs:       2100,
		promotionVerified: true,
		haproxyMs:         2400,
		haproxyVerified:   true,
		firstReadMs:       4200,
		firstReadVerified: true,
	}
	res := workload.Result{
		TotalRequests:        20,
		ConfirmedWrites:      18,
		FirstRecoveryWriteAt: &writeAt,
	}

	totalMs, rto := computeRTOBreakdown(st, res, t0.Add(8*time.Second))
	if totalMs != 4850 || rto.TotalRTOMs != 4850 {
		t.Fatalf("expected TotalRTOMs=4850, got %d", rto.TotalRTOMs)
	}
	if rto.ElectionStatus != "not_separately_instrumented" || rto.ElectionMs != 0 {
		t.Fatalf("expected uninstrumented election not to duplicate promotion, got status=%q ms=%d", rto.ElectionStatus, rto.ElectionMs)
	}
	if rto.PoolRecoveryStatus != "not_separately_instrumented" || rto.PoolRecoveryMs != 0 {
		t.Fatalf("expected uninstrumented pool recovery not to duplicate write RTO, got status=%q ms=%d", rto.PoolRecoveryStatus, rto.PoolRecoveryMs)
	}
	if rto.PromotionMs != 2100 || rto.HAProxyRecoveryMs != 2400 || rto.FirstSQLReadMs != 4200 || rto.FirstSQLWriteMs != 4850 {
		t.Fatalf("expected distinct milestone durations, got %+v", rto)
	}
}

func TestComputeRTOBreakdown_MissingFaultTimestamp(t *testing.T) {
	res := workload.Result{TotalRequests: 1, ConfirmedWrites: 1}
	totalMs, rto := computeRTOBreakdown(stageTimings{}, res, time.Now().UTC())
	if totalMs != 0 || rto.RTOStatus != "unavailable_no_fault_timestamp" {
		t.Fatalf("expected unavailable_no_fault_timestamp, got totalMs=%d status=%q", totalMs, rto.RTOStatus)
	}
}
