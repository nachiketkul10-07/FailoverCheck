package workload

import (
	"errors"
	"testing"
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
