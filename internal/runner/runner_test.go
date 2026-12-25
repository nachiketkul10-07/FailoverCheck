package runner

import (
	"testing"
	"time"

	"failovercheck/internal/workload"
)

func TestComputeRTOBreakdown_UnavailableWhenNoPostRecoveryWrite(t *testing.T) {
	t0 := time.Date(2026, 12, 26, 1, 0, 0, 0, time.UTC)
	st := stageTimings{
		faultAt:     t0,
		electionMs:  1200,
		promotionMs: 1200,
		haproxyMs:   1500,
	}
	res := workload.Result{
		TotalRequests:        10,
		ConfirmedWrites:      8,
		FirstRecoveryWriteAt: nil,
	}

	totalMs, rto := computeRTOBreakdown(st, res, 3500, t0.Add(10*time.Second))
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

func TestComputeRTOBreakdown_IndependentReadAndWrite(t *testing.T) {
	t0 := time.Date(2026, 12, 26, 1, 0, 0, 0, time.UTC)
	writeAt := t0.Add(4850 * time.Millisecond)
	st := stageTimings{
		faultAt:     t0,
		electionMs:  2100,
		promotionMs: 2100,
		haproxyMs:   2400,
	}
	res := workload.Result{
		TotalRequests:        20,
		ConfirmedWrites:      18,
		FirstRecoveryWriteAt: &writeAt,
	}

	totalMs, rto := computeRTOBreakdown(st, res, 4200, t0.Add(8*time.Second))
	if totalMs != 4850 || rto.TotalRTOMs != 4850 {
		t.Fatalf("expected TotalRTOMs=4850, got %d", rto.TotalRTOMs)
	}
	if rto.RTOStatus != "measured" {
		t.Fatalf("expected rto_status=measured, got %q", rto.RTOStatus)
	}
	if rto.FirstSQLReadMs != 4200 || rto.FirstSQLWriteMs != 4850 {
		t.Fatalf("expected independent read=4200 write=4850, got read=%d write=%d", rto.FirstSQLReadMs, rto.FirstSQLWriteMs)
	}
}

func TestComputeRTOBreakdown_MissingFaultTimestamp(t *testing.T) {
	res := workload.Result{TotalRequests: 1, ConfirmedWrites: 1}
	totalMs, rto := computeRTOBreakdown(stageTimings{}, res, 0, time.Now().UTC())
	if totalMs != 0 || rto.RTOStatus != "unavailable_no_fault_timestamp" {
		t.Fatalf("expected unavailable_no_fault_timestamp, got totalMs=%d status=%q", totalMs, rto.RTOStatus)
	}
}
