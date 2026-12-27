package agent

import (
	"encoding/json"
	"os"
	"path/filepath"
	"sync"

	"failovercheck/internal/agentclient"
)

type PersistentState struct {
	mu                 sync.Mutex
	path               string
	PendingCompletions map[string]agentclient.CompleteRequest `json:"pending_completions"`
}

func LoadState(path string) (*PersistentState, error) {
	st := &PersistentState{
		path:               path,
		PendingCompletions: make(map[string]agentclient.CompleteRequest),
	}
	b, err := os.ReadFile(path)
	if err != nil {
		if os.IsNotExist(err) {
			return st, nil
		}
		return st, err
	}
	_ = json.Unmarshal(b, st)
	if st.PendingCompletions == nil {
		st.PendingCompletions = make(map[string]agentclient.CompleteRequest)
	}
	return st, nil
}

func (s *PersistentState) SavePending(jobID string, req agentclient.CompleteRequest) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.PendingCompletions[jobID] = req
	return s.flushLocked()
}

func (s *PersistentState) RemovePending(jobID string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.PendingCompletions, jobID)
	return s.flushLocked()
}

func (s *PersistentState) ListPending() map[string]agentclient.CompleteRequest {
	s.mu.Lock()
	defer s.mu.Unlock()
	cp := make(map[string]agentclient.CompleteRequest, len(s.PendingCompletions))
	for k, v := range s.PendingCompletions {
		cp[k] = v
	}
	return cp
}

func (s *PersistentState) flushLocked() error {
	if s.path == "" {
		return nil
	}
	if err := os.MkdirAll(filepath.Dir(s.path), 0750); err != nil {
		return err
	}
	b, err := json.MarshalIndent(s, "", "  ")
	if err != nil {
		return err
	}
	tmp := s.path + ".tmp"
	if err := os.WriteFile(tmp, b, 0600); err != nil {
		return err
	}
	return os.Rename(tmp, s.path)
}
