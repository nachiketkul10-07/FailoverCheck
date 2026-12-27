package agentclient

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"

	"failovercheck/internal/target"
)

type Client struct {
	BaseURL    string
	AgentToken string
	HTTP       *http.Client
}

func New(baseURL, agentToken string) *Client {
	return &Client{
		BaseURL:    strings.TrimRight(baseURL, "/"),
		AgentToken: agentToken,
		HTTP:       &http.Client{Timeout: 15 * time.Second},
	}
}

type EnrollResponse struct {
	AgentID       string `json:"agent_id"`
	TeamID        string `json:"team_id"`
	EnvironmentID string `json:"environment_id"`
	AgentToken    string `json:"agent_token"`
}

type JobAssignment struct {
	ID             string                 `json:"id"`
	TeamID         string                 `json:"team_id"`
	EnvironmentID  string                 `json:"environment_id"`
	ScenarioID     string                 `json:"scenario_id"`
	Options        map[string]interface{} `json:"options"`
	LeaseToken     string                 `json:"lease_token"`
	LeaseExpiresAt string                 `json:"lease_expires_at"`
}

type JobEvent struct {
	Seq       int    `json:"seq"`
	Phase     string `json:"phase"`
	EventType string `json:"event_type"`
	Component string `json:"component"`
	NodeID    string `json:"node_id,omitempty"`
	Message   string `json:"message"`
}

type CompleteRequest struct {
	LeaseToken   string                 `json:"lease_token"`
	Status       string                 `json:"status"`
	ErrorMessage string                 `json:"error_message,omitempty"`
	Summary      map[string]interface{} `json:"summary,omitempty"`
	Report       *ReportMetadata        `json:"report,omitempty"`
}

type ReportMetadata struct {
	R2KeyJSON        string   `json:"r2_key_json"`
	R2KeyHTML        string   `json:"r2_key_html,omitempty"`
	R2KeyJUnit       string   `json:"r2_key_junit,omitempty"`
	ChecksumSHA256   string   `json:"checksum_sha256"`
	SizeBytes        int      `json:"size_bytes"`
	RTOMs            *int64   `json:"rto_ms,omitempty"`
	RTOStatus        string   `json:"rto_status"`
	AvailabilityPct  *float64 `json:"availability_pct,omitempty"`
	InvariantsPassed int      `json:"invariants_passed"`
	InvariantsTotal  int      `json:"invariants_total"`
}

func (c *Client) Enroll(ctx context.Context, code, hostname, osArch, version string) (EnrollResponse, error) {
	var out EnrollResponse
	err := c.doJSON(ctx, http.MethodPost, "/api/agent/enroll", false, map[string]string{
		"enrollment_code": code,
		"hostname":        hostname,
		"os_arch":         osArch,
		"version":         version,
	}, &out)
	return out, err
}

func (c *Client) Poll(ctx context.Context, version, hostname, osArch string, caps target.Capabilities) (*JobAssignment, error) {
	var out struct {
		Status string         `json:"status"`
		Job    *JobAssignment `json:"job"`
	}
	if err := c.doJSON(ctx, http.MethodPost, "/api/agent/poll", true, map[string]any{
		"version":      version,
		"hostname":     hostname,
		"os_arch":      osArch,
		"capabilities": caps,
	}, &out); err != nil {
		return nil, err
	}
	return out.Job, nil
}

func (c *Client) Heartbeat(ctx context.Context, version, hostname, osArch string, caps target.Capabilities) error {
	return c.doJSON(ctx, http.MethodPost, "/api/agent/heartbeat", true, map[string]any{
		"version":      version,
		"hostname":     hostname,
		"os_arch":      osArch,
		"capabilities": caps,
	}, nil)
}

func (c *Client) UploadDiscovery(ctx context.Context, snap target.DiscoverySnapshot) error {
	return c.doJSON(ctx, http.MethodPost, "/api/agent/discovery", true, map[string]any{
		"pg_topology_type": snap.TopologyType,
		"capabilities":     snap.Capabilities,
		"topology":         snap,
	}, nil)
}

func (c *Client) ClaimJob(ctx context.Context) (*JobAssignment, error) {
	var out struct {
		Job *JobAssignment `json:"job"`
	}
	if err := c.doJSON(ctx, http.MethodPost, "/api/agent/jobs/claim", true, map[string]any{}, &out); err != nil {
		return nil, err
	}
	return out.Job, nil
}

func (c *Client) PostEvents(ctx context.Context, jobID, leaseToken string, events []JobEvent) error {
	return c.doJSON(ctx, http.MethodPost, fmt.Sprintf("/api/agent/jobs/%s/events", jobID), true, map[string]any{
		"lease_token": leaseToken,
		"events":      events,
	}, nil)
}

func (c *Client) UploadReport(ctx context.Context, jobID, leaseToken, format string, body []byte) (string, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodPut, fmt.Sprintf("%s/api/agent/jobs/%s/report/%s", c.BaseURL, jobID, format), bytes.NewReader(body))
	if err != nil {
		return "", err
	}
	req.Header.Set("Authorization", "Bearer "+c.AgentToken)
	req.Header.Set("X-Job-Lease", leaseToken)
	resp, err := c.HTTP.Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 300 {
		b, _ := io.ReadAll(io.LimitReader(resp.Body, 1024))
		return "", fmt.Errorf("upload report %s failed HTTP %d: %s", format, resp.StatusCode, string(b))
	}
	var out struct {
		R2Key string `json:"r2_key"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&out); err != nil {
		return "", err
	}
	return out.R2Key, nil
}

func (c *Client) CompleteJob(ctx context.Context, jobID string, req CompleteRequest) error {
	return c.doJSON(ctx, http.MethodPost, fmt.Sprintf("/api/agent/jobs/%s/complete", jobID), true, req, nil)
}

func (c *Client) doJSON(ctx context.Context, method, path string, auth bool, body any, out any) error {
	var reader io.Reader
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			return err
		}
		reader = bytes.NewReader(b)
	}
	req, err := http.NewRequestWithContext(ctx, method, c.BaseURL+path, reader)
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	if auth {
		req.Header.Set("Authorization", "Bearer "+c.AgentToken)
	}
	resp, err := c.HTTP.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 300 {
		b, _ := io.ReadAll(io.LimitReader(resp.Body, 1024))
		return fmt.Errorf("%s %s returned HTTP %d: %s", method, path, resp.StatusCode, string(b))
	}
	if out != nil {
		return json.NewDecoder(resp.Body).Decode(out)
	}
	return nil
}
