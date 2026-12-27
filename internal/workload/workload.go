package workload

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"math"
	"regexp"
	"sort"
	"strings"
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
	ClientID    string
	Seq         int
	Phase       models.RunState
	Payload     string
	PayloadHash string
	InvokedAt   time.Time
	CompletedAt time.Time
	Succeeded   bool
	Uncertain   bool
	LatencyMs   float64
	ServedPort  int
}

type Result struct {
	TotalRequests         int
	FailedRequests        int
	DefinitelyFailed      int
	ConfirmedWrites       int
	UncertainOutcomes     int
	UncertainCommitted    int
	UncertainRolledBack   int
	DuplicateBlockedCount int
	PayloadMismatchCount  int
	ReconciliationFailed  int
	AcknowledgedLost      int
	AcknowledgedRecovered int
	P50LatencyMs          float64
	P95LatencyMs          float64
	P99LatencyMs          float64
	FirstFailureAfterAt   *time.Time
	FirstRecoveryWriteAt  *time.Time
	LastPortSeen          int
	Traces                []models.OperationTrace
}

var (
	ErrDuplicateOperation = errors.New("duplicate operation_id with identical payload rejected (23505)")
	ErrPayloadMismatch    = errors.New("reused operation_id with different payload_hash rejected")
)

type Runner struct {
	pool            *pgxpool.Pool
	runID           string
	tableRef        string
	mu              sync.Mutex
	rtoMu           sync.Mutex
	admitMu         sync.Mutex
	admitCond       *sync.Cond
	onWaitEnter     func()
	ops             []OpRecord
	seqGen          atomic.Int64
	inFlight        int64
	paused          bool
	currentPhase    atomic.Value
	faultAt         atomic.Pointer[time.Time]
	recoveryStartAt *time.Time
	firstFailureAt  atomic.Pointer[time.Time]
	firstAfterFault *time.Time
}

var identPattern = regexp.MustCompile(`^[a-z][a-z0-9_]{0,31}$`)

// ValidateIdentifier validates a single PostgreSQL schema or table identifier.
func ValidateIdentifier(ident string) (string, error) {
	s := strings.TrimSpace(ident)
	if !identPattern.MatchString(s) {
		return "", fmt.Errorf("invalid postgresql identifier %q", ident)
	}
	return s, nil
}

// ValidateTableRef validates an unqualified table name or schema.table reference.
func ValidateTableRef(tableRef string) (string, error) {
	s := strings.TrimSpace(tableRef)
	parts := strings.Split(s, ".")
	switch len(parts) {
	case 1:
		return ValidateIdentifier(parts[0])
	case 2:
		schema, err := ValidateIdentifier(parts[0])
		if err != nil {
			return "", err
		}
		if schema == "public" {
			return "", fmt.Errorf("refusing qualified table reference in public schema: %q", tableRef)
		}
		tbl, err := ValidateIdentifier(parts[1])
		if err != nil {
			return "", err
		}
		return schema + "." + tbl, nil
	default:
		return "", fmt.Errorf("invalid table reference %q", tableRef)
	}
}

func NewRunner(pool *pgxpool.Pool, runID string) *Runner {
	r, _ := NewRunnerInSchema(pool, runID, "")
	return r
}

func NewRunnerInSchema(pool *pgxpool.Pool, runID, schema string) (*Runner, error) {
	tableRef := "fc_workload_ops"
	if strings.TrimSpace(schema) != "" {
		safeSchema, err := ValidateIdentifier(schema)
		if err != nil {
			return nil, err
		}
		if safeSchema == "public" {
			return nil, fmt.Errorf("refusing customer workload runner in public schema")
		}
		tableRef = safeSchema + ".fc_workload_ops"
	}
	r := &Runner{
		pool:     pool,
		runID:    runID,
		tableRef: tableRef,
	}
	r.admitCond = sync.NewCond(&r.admitMu)
	r.currentPhase.Store(models.RunBaseline)
	return r, nil
}

func (r *Runner) SetPhase(phase models.RunState) {
	r.currentPhase.Store(phase)
}

// PauseWrites atomically blocks any new workload operations from being admitted.
// Once PauseWrites returns, no subsequent tryAdmit call can succeed until ResumeWrites.
func (r *Runner) PauseWrites() {
	r.admitMu.Lock()
	r.paused = true
	r.admitMu.Unlock()
}

func (r *Runner) ResumeWrites() {
	r.admitMu.Lock()
	r.paused = false
	r.admitMu.Unlock()
}

func (r *Runner) InFlight() int64 {
	r.admitMu.Lock()
	n := r.inFlight
	r.admitMu.Unlock()
	return n
}

// tryAdmit atomically checks !paused and registers an in-flight operation.
func (r *Runner) tryAdmit() bool {
	r.admitMu.Lock()
	if r.paused {
		r.admitMu.Unlock()
		return false
	}
	r.inFlight++
	r.admitMu.Unlock()
	return true
}

func (r *Runner) releaseAdmit() {
	r.admitMu.Lock()
	r.inFlight--
	if r.inFlight <= 0 {
		r.inFlight = 0
		r.admitCond.Broadcast()
	}
	r.admitMu.Unlock()
}

// WaitDrained blocks until every previously admitted operation finishes or ctx is cancelled.
func (r *Runner) WaitDrained(ctx context.Context) error {
	done := make(chan struct{})
	go func() {
		select {
		case <-ctx.Done():
			r.admitMu.Lock()
			r.admitCond.Broadcast()
			r.admitMu.Unlock()
		case <-done:
		}
	}()
	defer close(done)

	r.admitMu.Lock()
	defer r.admitMu.Unlock()
	for r.inFlight > 0 {
		if err := ctx.Err(); err != nil {
			return err
		}
		if r.onWaitEnter != nil {
			r.onWaitEnter()
		}
		r.admitCond.Wait()
	}
	return nil
}

func (r *Runner) MarkFaultInjected(t time.Time) {
	r.faultAt.Store(&t)
}

// MarkRecoveryWindowStart marks when service recovery begins (only after fault/isolation
// has taken effect and cluster/HAProxy/writer recovery is verified), resetting any
// prior post-recovery timestamp so pre-recovery writes cannot count toward RTO.
func (r *Runner) MarkRecoveryWindowStart(t time.Time) {
	r.rtoMu.Lock()
	ts := t
	r.recoveryStartAt = &ts
	r.firstAfterFault = nil
	r.rtoMu.Unlock()
}

func (r *Runner) recordWriteTiming(invokedAt, completedAt time.Time, succeeded bool) {
	if succeeded {
		r.rtoMu.Lock()
		if r.recoveryStartAt != nil && !invokedAt.Before(*r.recoveryStartAt) && r.firstAfterFault == nil {
			ts := completedAt
			r.firstAfterFault = &ts
		}
		r.rtoMu.Unlock()
		return
	}
	if f := r.faultAt.Load(); f != nil && completedAt.After(*f) {
		ts := completedAt
		r.firstFailureAt.CompareAndSwap(nil, &ts)
	}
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
				if r.tryAdmit() {
					r.execOne(ctx, workerID)
				}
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

func hashPayload(p string) string {
	sum := sha256.Sum256([]byte(p))
	return hex.EncodeToString(sum[:16])
}

func (r *Runner) execOne(ctx context.Context, workerID int) {
	defer r.releaseAdmit()
	opID := uuid.NewString()
	clientID := fmt.Sprintf("worker-%d", workerID)
	seq := int(r.seqGen.Add(1))
	payload := fmt.Sprintf("worker-%d-seq-%d", workerID, seq)
	pHash := hashPayload(payload)
	phase, _ := r.currentPhase.Load().(models.RunState)

	opCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()

	invokedAt := time.Now().UTC()
	var port int
	err := r.pool.QueryRow(opCtx, fmt.Sprintf(`
		INSERT INTO %s (operation_id, run_id, client_id, seq, payload_hash, payload, phase, served_by_port)
		VALUES ($1, $2, $3, $4, $5, $6, $7, inet_server_port())
		RETURNING served_by_port
	`, r.tableRef), opID, r.runID, clientID, seq, pHash, payload, string(phase)).Scan(&port)
	completedAt := time.Now().UTC()
	latMs := float64(completedAt.Sub(invokedAt).Microseconds()) / 1000.0

	rec := OpRecord{
		OperationID: opID,
		ClientID:    clientID,
		Seq:         seq,
		Phase:       phase,
		Payload:     payload,
		PayloadHash: pHash,
		InvokedAt:   invokedAt,
		CompletedAt: completedAt,
		LatencyMs:   latMs,
		ServedPort:  port,
	}

	if err == nil {
		rec.Succeeded = true
		r.recordWriteTiming(invokedAt, completedAt, true)
	} else {
		r.recordWriteTiming(invokedAt, completedAt, false)
		msg := strings.ToLower(err.Error())
		if strings.Contains(msg, "connection refused") {
			rec.Uncertain = false
		} else {
			rec.Uncertain = true
		}
	}

	r.mu.Lock()
	r.ops = append(r.ops, rec)
	r.mu.Unlock()
}

// ReconcileAndTestDuplicates reconciles every uncertain and confirmed write against
// the recovered primary, retries absent uncertain writes idempotently with the same
// operation_id, and tests both duplicate-key (23505) and payload-mismatch rejection in DB.
func (r *Runner) ReconcileAndTestDuplicates(ctx context.Context) Result {
	r.mu.Lock()
	opsCopy := make([]OpRecord, len(r.ops))
	copy(opsCopy, r.ops)
	r.mu.Unlock()

	var res Result
	res.TotalRequests = len(opsCopy)
	res.FirstFailureAfterAt = r.firstFailureAt.Load()
	r.rtoMu.Lock()
	if r.firstAfterFault != nil {
		ts := *r.firstAfterFault
		res.FirstRecoveryWriteAt = &ts
	}
	r.rtoMu.Unlock()
	res.Traces = make([]models.OperationTrace, 0, len(opsCopy))

	latencies := make([]float64, 0, len(opsCopy))
	var sampleConfirmed OpRecord
	retriedAbsentCount := 0

	for _, op := range opsCopy {
		latencies = append(latencies, op.LatencyMs)
		trace := models.OperationTrace{
			OperationID:    op.OperationID,
			ClientID:       op.ClientID,
			Sequence:       op.Seq,
			Phase:          op.Phase,
			PayloadHash:    op.PayloadHash,
			RequestedValue: op.Payload,
			InvokedAt:      op.InvokedAt,
			CompletedAt:    op.CompletedAt,
			ServedPort:     op.ServedPort,
			LatencyMs:      op.LatencyMs,
		}

		if op.Succeeded {
			res.ConfirmedWrites++
			res.LastPortSeen = op.ServedPort
			if sampleConfirmed.OperationID == "" {
				sampleConfirmed = op
			}
			trace.OriginalOutcome = "confirmed_committed"

			var foundHash string
			qCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
			err := r.pool.QueryRow(qCtx, fmt.Sprintf("SELECT payload_hash FROM %s WHERE operation_id = $1", r.tableRef), op.OperationID).Scan(&foundHash)
			cancel()
			if err == nil && foundHash == op.PayloadHash {
				res.AcknowledgedRecovered++
				trace.FinalDBPresent = true
				trace.ReconciledOutcome = "confirmed_committed"
			} else {
				res.AcknowledgedLost++
				trace.FinalDBPresent = false
				trace.ReconciledOutcome = "reconciliation_failed"
				res.ReconciliationFailed++
			}
		} else {
			res.FailedRequests++
			if !op.Uncertain {
				res.DefinitelyFailed++
				trace.OriginalOutcome = "definitely_failed"
				trace.ReconciledOutcome = "reconciled_not_committed"
				trace.FinalDBPresent = false
			} else {
				res.UncertainOutcomes++
				trace.OriginalOutcome = "uncertain"
				now := time.Now().UTC()
				trace.ReconcileQueryAt = &now

				var foundHash string
				qCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
				err := r.pool.QueryRow(qCtx, fmt.Sprintf("SELECT payload_hash FROM %s WHERE operation_id = $1", r.tableRef), op.OperationID).Scan(&foundHash)
				cancel()
				if err == nil && foundHash == op.PayloadHash {
					res.UncertainCommitted++
					trace.FinalDBPresent = true
					trace.ReconciledOutcome = "reconciled_committed"
				} else {
					res.UncertainRolledBack++
					trace.FinalDBPresent = false
					trace.ReconciledOutcome = "reconciled_not_committed"

					// Idempotent retry using the exact same operation_id (bounded to first 3 absent ops)
					if retriedAbsentCount < 3 {
						retriedAbsentCount++
						retryCtx, rCancel := context.WithTimeout(ctx, 2*time.Second)
						_, rErr := r.pool.Exec(retryCtx, fmt.Sprintf(`
							INSERT INTO %s (operation_id, run_id, client_id, seq, payload_hash, payload, phase, served_by_port)
							VALUES ($1, $2, $3, $4, $5, $6, 'reconcile_retry', inet_server_port())
						`, r.tableRef), op.OperationID, r.runID, op.ClientID, op.Seq, op.PayloadHash, op.Payload)
						rCancel()
						if rErr == nil {
							trace.FinalDBPresent = true
							trace.ReconciledOutcome = "reconciled_retried_committed"
						} else {
							var pgErr *pgconn.PgError
							if errors.As(rErr, &pgErr) && pgErr.Code == "23505" {
								trace.FinalDBPresent = true
								trace.DuplicatePrevented = true
								res.DuplicateBlockedCount++
							}
						}
					}
				}
			}
		}

		res.Traces = append(res.Traces, trace)
	}

	// Test duplicate prevention & payload-mismatch validation via application-level idempotent helper
	if sampleConfirmed.OperationID != "" {
		dupCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
		errIdent := ExecIdempotentWriteInTable(dupCtx, r.pool, r.tableRef, sampleConfirmed.OperationID, r.runID, sampleConfirmed.ClientID, 0, sampleConfirmed.Payload, "cleanup")
		cancel()
		if errors.Is(errIdent, ErrDuplicateOperation) {
			res.DuplicateBlockedCount++
			for i := range res.Traces {
				if res.Traces[i].OperationID == sampleConfirmed.OperationID {
					res.Traces[i].DuplicatePrevented = true
					break
				}
			}
		}

		mismatchPayload := sampleConfirmed.Payload + "-mutated"
		mCtx, mCancel := context.WithTimeout(ctx, 2*time.Second)
		errMismatch := ExecIdempotentWriteInTable(mCtx, r.pool, r.tableRef, sampleConfirmed.OperationID, r.runID, sampleConfirmed.ClientID, 0, mismatchPayload, "mismatch_test")
		mCancel()
		if errors.Is(errMismatch, ErrPayloadMismatch) {
			res.PayloadMismatchCount++
			for i := range res.Traces {
				if res.Traces[i].OperationID == sampleConfirmed.OperationID {
					res.Traces[i].PayloadMismatchRejected = true
					break
				}
			}
		}
	}

	res.P50LatencyMs = percentile(latencies, 50)
	res.P95LatencyMs = percentile(latencies, 95)
	res.P99LatencyMs = percentile(latencies, 99)
	return res
}

// ExecIdempotentWrite inserts an operation into fc_workload_ops and classifies 23505 conflicts.
func ExecIdempotentWrite(ctx context.Context, pool *pgxpool.Pool, opID, runID, clientID string, seq int, payload, phase string) error {
	return ExecIdempotentWriteInTable(ctx, pool, "fc_workload_ops", opID, runID, clientID, seq, payload, phase)
}

// ExecIdempotentWriteInTable inserts an operation into the specified qualified table
// and, on 23505 conflict, distinguishes an identical-payload duplicate retry from a payload-mismatch reuse.
func ExecIdempotentWriteInTable(ctx context.Context, pool *pgxpool.Pool, tableRef, opID, runID, clientID string, seq int, payload, phase string) error {
	safeTable, err := ValidateTableRef(tableRef)
	if err != nil {
		return err
	}
	pHash := hashPayload(payload)
	_, err = pool.Exec(ctx, fmt.Sprintf(`
		INSERT INTO %s (operation_id, run_id, client_id, seq, payload_hash, payload, phase, served_by_port)
		VALUES ($1, $2, $3, $4, $5, $6, $7, inet_server_port())
	`, safeTable), opID, runID, clientID, seq, pHash, payload, phase)
	if err == nil {
		return nil
	}
	var pgErr *pgconn.PgError
	if !errors.As(err, &pgErr) || pgErr.Code != "23505" {
		return err
	}
	var storedHash string
	if qErr := pool.QueryRow(ctx, fmt.Sprintf("SELECT payload_hash FROM %s WHERE operation_id = $1", safeTable), opID).Scan(&storedHash); qErr != nil {
		return qErr
	}
	return ClassifyConflict(pHash, storedHash)
}

func ClassifyConflict(newHash, storedHash string) error {
	if newHash == storedHash {
		return ErrDuplicateOperation
	}
	return ErrPayloadMismatch
}

func (r *Runner) ToTransactionSummary(res Result) models.TransactionSummary {
	return models.TransactionSummary{
		AttemptedWrites:       res.TotalRequests,
		ConfirmedWrites:       res.ConfirmedWrites,
		DefinitelyFailed:      res.DefinitelyFailed,
		FailedClientWrites:    res.FailedRequests,
		UncertainOutcomes:     res.UncertainOutcomes,
		UncertainCommitted:    res.UncertainCommitted,
		UncertainRolledBack:   res.UncertainRolledBack,
		DuplicateBlockedCount: res.DuplicateBlockedCount,
		PayloadMismatchCount:  res.PayloadMismatchCount,
		ReconciliationFailed:  res.ReconciliationFailed,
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
