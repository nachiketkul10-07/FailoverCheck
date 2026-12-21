package workload

import (
	"context"
	"errors"
	"fmt"
	"math"
	"sort"
	"sync"
	"sync/atomic"
	"time"

	"failovercheck/internal/models"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
)

type OpRecord struct {
	OperationID string
	Seq         int
	Succeeded   bool
	Uncertain   bool
	LatencyMs   float64
	ServedPort  int
	Timestamp   time.Time
}

type Result struct {
	TotalRequests         int
	FailedRequests        int
	ConfirmedWrites       int
	UncertainOutcomes     int
	UncertainCommitted    int
	UncertainRolledBack   int
	DuplicateBlockedCount int
	P50LatencyMs          float64
	P95LatencyMs          float64
	P99LatencyMs          float64
	FirstRecoveryWriteAt  *time.Time
	LastPortSeen          int
}

type Runner struct {
	pool            *pgxpool.Pool
	runID           string
	mu              sync.Mutex
	ops             []OpRecord
	seqGen          atomic.Int64
	faultAt         atomic.Pointer[time.Time]
	firstAfterFault atomic.Pointer[time.Time]
}

func NewRunner(pool *pgxpool.Pool, runID string) *Runner {
	return &Runner{
		pool:  pool,
		runID: runID,
	}
}

func (r *Runner) MarkFaultInjected(t time.Time) {
	r.faultAt.Store(&t)
}

func (r *Runner) Run(ctx context.Context, concurrency int) {
	if concurrency < 1 {
		concurrency = 1
	}
	if concurrency > 8 {
		concurrency = 8
	}

	var wg sync.WaitGroup
	for i := 0; i < concurrency; i++ {
		wg.Add(1)
		go func(workerID int) {
			defer wg.Done()
			for {
				select {
				case <-ctx.Done():
					return
				default:
				}
				r.execOne(ctx, workerID)
				select {
				case <-ctx.Done():
					return
				case <-time.After(180 * time.Millisecond):
				}
			}
		}(i)
	}
	wg.Wait()
}

func (r *Runner) execOne(ctx context.Context, workerID int) {
	opID := uuid.NewString()
	seq := int(r.seqGen.Add(1))
	opCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()

	start := time.Now()
	var port int
	err := r.pool.QueryRow(opCtx, `
		INSERT INTO fc_workload_ops (operation_id, run_id, seq, payload, served_by_port)
		VALUES ($1, $2, $3, $4, inet_server_port())
		RETURNING served_by_port
	`, opID, r.runID, seq, fmt.Sprintf("worker-%d-seq-%d", workerID, seq)).Scan(&port)
	latMs := float64(time.Since(start).Microseconds()) / 1000.0

	rec := OpRecord{
		OperationID: opID,
		Seq:         seq,
		LatencyMs:   latMs,
		ServedPort:  port,
		Timestamp:   time.Now(),
	}

	if err == nil {
		rec.Succeeded = true
		if f := r.faultAt.Load(); f != nil && rec.Timestamp.After(*f) {
			r.firstAfterFault.CompareAndSwap(nil, &rec.Timestamp)
		}
	} else {
		// If the error was a timeout or connection drop after sending SQL, outcome is uncertain.
		rec.Uncertain = true
	}

	r.mu.Lock()
	r.ops = append(r.ops, rec)
	r.mu.Unlock()
}

// ReconcileAndTestDuplicates queries the recovered primary to determine whether
// uncertain operations committed, and verifies unique-constraint duplicate prevention.
func (r *Runner) ReconcileAndTestDuplicates(ctx context.Context) Result {
	r.mu.Lock()
	opsCopy := make([]OpRecord, len(r.ops))
	copy(opsCopy, r.ops)
	r.mu.Unlock()

	var res Result
	res.TotalRequests = len(opsCopy)
	res.FirstRecoveryWriteAt = r.firstAfterFault.Load()

	latencies := make([]float64, 0, len(opsCopy))
	var sampleConfirmedID string

	for _, op := range opsCopy {
		latencies = append(latencies, op.LatencyMs)
		if op.Succeeded {
			res.ConfirmedWrites++
			res.LastPortSeen = op.ServedPort
			if sampleConfirmedID == "" {
				sampleConfirmedID = op.OperationID
			}
			continue
		}
		res.FailedRequests++
		if op.Uncertain {
			res.UncertainOutcomes++
			var found int
			qCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
			err := r.pool.QueryRow(qCtx, "SELECT 1 FROM fc_workload_ops WHERE operation_id = $1", op.OperationID).Scan(&found)
			cancel()
			if err == nil && found == 1 {
				res.UncertainCommitted++
			} else {
				res.UncertainRolledBack++
			}
		}
	}

	// Test duplicate prevention with an already-committed operation_id
	if sampleConfirmedID != "" {
		dupCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
		_, err := r.pool.Exec(dupCtx, `
			INSERT INTO fc_workload_ops (operation_id, run_id, seq, payload, served_by_port)
			VALUES ($1, $2, 0, 'duplicate-check', inet_server_port())
		`, sampleConfirmedID, r.runID)
		cancel()
		var pgErr *pgconn.PgError
		if errors.As(err, &pgErr) && pgErr.Code == "23505" {
			res.DuplicateBlockedCount++
		}
	}

	res.P50LatencyMs = percentile(latencies, 50)
	res.P95LatencyMs = percentile(latencies, 95)
	res.P99LatencyMs = percentile(latencies, 99)
	return res
}

func (r *Runner) ToTransactionSummary(res Result) models.TransactionSummary {
	return models.TransactionSummary{
		AttemptedWrites:       res.TotalRequests,
		ConfirmedWrites:       res.ConfirmedWrites,
		FailedClientWrites:    res.FailedRequests,
		UncertainOutcomes:     res.UncertainOutcomes,
		UncertainCommitted:    res.UncertainCommitted,
		UncertainRolledBack:   res.UncertainRolledBack,
		DuplicateBlockedCount: res.DuplicateBlockedCount,
	}
}

func percentile(vals []float64, p float64) float64 {
	if len(vals) == 0 {
		return 0
	}
	cp := make([]float64, len(vals))
	copy(cp, vals)
	sort.Float64s(cp)
	idx := int(math.Ceil((p/100.0)*float64(len(cp)))) - 1
	if idx < 0 {
		idx = 0
	}
	if idx >= len(cp) {
		idx = len(cp) - 1
	}
	return math.Round(cp[idx]*100) / 100
}
