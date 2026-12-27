package workload

import (
	"context"
	"errors"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func TestClassifyConflict(t *testing.T) {
	h1 := hashPayload("worker-1-seq-1")
	h2 := hashPayload("worker-1-seq-1-mutated")

	if err := ClassifyConflict(h1, h1); !errors.Is(err, ErrDuplicateOperation) {
		t.Fatalf("expected ErrDuplicateOperation for identical payload hash, got %v", err)
	}
	if err := ClassifyConflict(h2, h1); !errors.Is(err, ErrPayloadMismatch) {
		t.Fatalf("expected ErrPayloadMismatch for different payload hash, got %v", err)
	}
}

func TestRecoveryWindowIgnoresPreRecoveryWrites(t *testing.T) {
	r := NewRunner(nil, "run-rto-test")
	t0 := time.Date(2026, 12, 26, 1, 0, 0, 0, time.UTC)
	r.MarkFaultInjected(t0)

	// 1. Write during FC-07 isolation or FC-02 switchover before recovery window starts
	r.recordWriteTiming(t0.Add(100*time.Millisecond), t0.Add(150*time.Millisecond), true)
	r.rtoMu.Lock()
	if r.firstAfterFault != nil {
		r.rtoMu.Unlock()
		t.Fatalf("expected nil firstAfterFault before MarkRecoveryWindowStart, got %v", *r.firstAfterFault)
	}
	r.rtoMu.Unlock()

	// 2. Recovery verified at t0 + 5s
	recStart := t0.Add(5 * time.Second)
	r.MarkRecoveryWindowStart(recStart)

	// 3. Stale in-flight write invoked before recStart but completing after recStart must be ignored
	r.recordWriteTiming(t0.Add(4900*time.Millisecond), t0.Add(5100*time.Millisecond), true)
	r.rtoMu.Lock()
	if r.firstAfterFault != nil {
		r.rtoMu.Unlock()
		t.Fatalf("expected stale pre-recovery write to be ignored, got %v", *r.firstAfterFault)
	}
	r.rtoMu.Unlock()

	// 4. Genuine post-recovery write invoked after recStart must be recorded
	postInvoke := t0.Add(5200 * time.Millisecond)
	postComplete := t0.Add(5240 * time.Millisecond)
	r.recordWriteTiming(postInvoke, postComplete, true)
	r.rtoMu.Lock()
	got := r.firstAfterFault
	r.rtoMu.Unlock()
	if got == nil || !got.Equal(postComplete) {
		t.Fatalf("expected firstAfterFault=%v, got %v", postComplete, got)
	}

	// 5. Calling MarkRecoveryWindowStart again resets prior timestamp
	r.MarkRecoveryWindowStart(t0.Add(6 * time.Second))
	r.rtoMu.Lock()
	if r.firstAfterFault != nil {
		r.rtoMu.Unlock()
		t.Fatalf("expected MarkRecoveryWindowStart to reset firstAfterFault")
	}
	r.rtoMu.Unlock()
}

func TestRecoveryWindowConcurrentWorkers(t *testing.T) {
	r := NewRunner(nil, "run-rto-concurrent")
	t0 := time.Now().UTC()
	r.MarkFaultInjected(t0)

	var wg sync.WaitGroup
	for i := 0; i < 8; i++ {
		wg.Add(1)
		go func(id int) {
			defer wg.Done()
			for j := 0; j < 20; j++ {
				inv := t0.Add(time.Duration(j*10) * time.Millisecond)
				comp := inv.Add(5 * time.Millisecond)
				r.recordWriteTiming(inv, comp, true)
			}
		}(i)
	}
	wg.Wait()

	// None of the pre-recovery writes should have been recorded
	r.rtoMu.Lock()
	if r.firstAfterFault != nil {
		r.rtoMu.Unlock()
		t.Fatalf("expected no pre-recovery write recorded under concurrency, got %v", *r.firstAfterFault)
	}
	r.rtoMu.Unlock()
}

func TestAtomicAdmissionPauseAndDeterministicDrain(t *testing.T) {
	r := NewRunner(nil, "run-atomic-drain")

	// Admit 4 operations deterministically using channels/barriers (no sleeps).
	const workers = 4
	admitted := make(chan struct{}, workers)
	releaseOps := make(chan struct{})
	var postPauseAdmitted atomic.Int32

	var wg sync.WaitGroup
	for i := 0; i < workers; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if !r.tryAdmit() {
				t.Errorf("expected initial tryAdmit to succeed")
				return
			}
			defer r.releaseAdmit()
			admitted <- struct{}{}
			<-releaseOps
		}()
	}

	for i := 0; i < workers; i++ {
		<-admitted
	}

	// PauseWrites returns only after r.paused = true under admitMu.
	r.PauseWrites()

	// Any concurrent or subsequent tryAdmit calls MUST be rejected.
	var lateWG sync.WaitGroup
	for i := 0; i < 8; i++ {
		lateWG.Add(1)
		go func() {
			defer lateWG.Done()
			if r.tryAdmit() {
				postPauseAdmitted.Add(1)
				r.releaseAdmit()
			}
		}()
	}
	lateWG.Wait()
	if got := postPauseAdmitted.Load(); got != 0 {
		t.Fatalf("expected 0 admissions after PauseWrites returned, got %d", got)
	}

	// WaitDrained must block until all 4 previously admitted operations release.
	drainDone := make(chan error, 1)
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer cancel()
		drainDone <- r.WaitDrained(ctx)
	}()

	select {
	case err := <-drainDone:
		t.Fatalf("WaitDrained returned prematurely before in-flight ops finished: %v", err)
	default:
	}

	close(releaseOps)
	wg.Wait()

	if err := <-drainDone; err != nil {
		t.Fatalf("WaitDrained failed after all ops finished: %v", err)
	}
	if r.InFlight() != 0 {
		t.Fatalf("expected InFlight=0 after WaitDrained, got %d", r.InFlight())
	}
}
