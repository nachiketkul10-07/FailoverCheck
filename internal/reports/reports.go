package reports

import (
	"bytes"
	"encoding/json"
	"encoding/xml"
	"fmt"
	"html/template"
	"time"

	"failovercheck/internal/models"
)

func GenerateJSON(run *models.TestRun) ([]byte, error) {
	return json.MarshalIndent(run, "", "  ")
}

type junitTestSuites struct {
	XMLName   xml.Name         `xml:"testsuites"`
	Tests     int              `xml:"tests,attr"`
	Failures  int              `xml:"failures,attr"`
	Time      string           `xml:"time,attr"`
	TestSuite []junitTestSuite `xml:"testsuite"`
}

type junitTestSuite struct {
	Name      string          `xml:"name,attr"`
	Tests     int             `xml:"tests,attr"`
	Failures  int             `xml:"failures,attr"`
	Time      string          `xml:"time,attr"`
	Timestamp string          `xml:"timestamp,attr"`
	TestCases []junitTestCase `xml:"testcase"`
}

type junitTestCase struct {
	Name      string        `xml:"name,attr"`
	ClassName string        `xml:"classname,attr"`
	Time      string        `xml:"time,attr"`
	Failure   *junitFailure `xml:"failure,omitempty"`
}

type junitFailure struct {
	Message string `xml:"message,attr"`
	Body    string `xml:",chardata"`
}

func GenerateJUnitXML(run *models.TestRun) ([]byte, error) {
	failures := 0
	if run.State != models.RunCompleted {
		failures = 1
	}
	durSec := fmt.Sprintf("%.3f", float64(run.DurationMs)/1000.0)
	tc := junitTestCase{
		Name:      run.ScenarioCode + " - " + run.ScenarioTitle,
		ClassName: "failovercheck." + run.ScenarioID,
		Time:      durSec,
	}
	if failures > 0 {
		tc.Failure = &junitFailure{
			Message: run.Error,
			Body:    fmt.Sprintf("State=%s Error=%s", run.State, run.Error),
		}
	}
	suites := junitTestSuites{
		Tests:    1,
		Failures: failures,
		Time:     durSec,
		TestSuite: []junitTestSuite{
			{
				Name:      "FailoverCheck",
				Tests:     1,
				Failures:  failures,
				Time:      durSec,
				Timestamp: run.StartedAt.UTC().Format(time.RFC3339),
				TestCases: []junitTestCase{tc},
			},
		},
	}
	var buf bytes.Buffer
	buf.WriteString(xml.Header)
	enc := xml.NewEncoder(&buf)
	enc.Indent("", "  ")
	if err := enc.Encode(suites); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

var htmlTmpl = template.Must(template.New("report").Parse(`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8"/>
<title>FailoverCheck Report - {{.ScenarioCode}} ({{.ID}})</title>
<style>
  body { font-family: ui-sans-serif, system-ui, -apple-system, sans-serif; margin: 2rem auto; max-width: 900px; color: #0f172a; line-height: 1.5; }
  h1, h2 { margin-bottom: 0.4rem; }
  .meta { color: #475569; font-size: 0.9rem; margin-bottom: 1.5rem; }
  .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 1rem; margin: 1.5rem 0; }
  .card { border: 1px solid #cbd5e1; border-radius: 8px; padding: 0.9rem; }
  .card label { display: block; font-size: 0.75rem; text-transform: uppercase; color: #64748b; }
  .card strong { font-size: 1.25rem; }
  table { width: 100%; border-collapse: collapse; margin-top: 1rem; font-size: 0.9rem; }
  th, td { border-bottom: 1px solid #e2e8f0; text-align: left; padding: 0.5rem; }
  th { background: #f8fafc; }
  .badge { display: inline-block; padding: 0.15rem 0.5rem; border-radius: 999px; font-size: 0.75rem; font-weight: 600; background: #e2e8f0; }
</style>
</head>
<body>
  <h1>FailoverCheck Evidence Report</h1>
  <div class="meta">
    <strong>{{.ScenarioCode}}: {{.ScenarioTitle}}</strong> · Run ID: <code>{{.ID}}</code> · Boot ID: <code>{{.BootID}}</code><br/>
    State: <span class="badge">{{.State}}</span> · Started: {{.StartedAt.Format "2006-01-02T15:04:05Z"}} · Duration: {{.DurationMs}} ms
  </div>
  <div class="grid">
    <div class="card"><label>Original Leader</label><strong>{{if .OriginalLeader}}{{.OriginalLeader}}{{else}}—{{end}}</strong></div>
    <div class="card"><label>Promoted Leader</label><strong>{{if .PromotedLeader}}{{.PromotedLeader}}{{else}}—{{end}}</strong></div>
    <div class="card"><label>Recovery Time</label><strong>{{.RecoveryDurationMs}} ms</strong></div>
    <div class="card"><label>SQL Verified</label><strong>{{.SQLVerified}} (port :{{.HAProxyRoutedPort}})</strong></div>
    <div class="card"><label>Confirmed / Failed</label><strong>{{.Transactions.ConfirmedWrites}} / {{.FailedRequests}}</strong></div>
    <div class="card"><label>P50 / P95 / P99</label><strong>{{.P50LatencyMs}} / {{.P95LatencyMs}} / {{.P99LatencyMs}} ms</strong></div>
  </div>
  <h2>Transaction Outcomes</h2>
  <p>Attempted: {{.Transactions.AttemptedWrites}} · Confirmed: {{.Transactions.ConfirmedWrites}} · Failed Client: {{.Transactions.FailedClientWrites}} · Uncertain: {{.Transactions.UncertainOutcomes}} (Committed: {{.Transactions.UncertainCommitted}}, Rolled back: {{.Transactions.UncertainRolledBack}}) · Duplicate Blocked: {{.Transactions.DuplicateBlockedCount}}</p>
  <h2>Event Timeline</h2>
  <table>
    <thead><tr><th>#</th><th>Timestamp (UTC)</th><th>Phase</th><th>Type</th><th>Message</th></tr></thead>
    <tbody>
      {{range .Events}}
      <tr><td>{{.Sequence}}</td><td>{{.Timestamp.Format "15:04:05.000Z"}}</td><td>{{.Phase}}</td><td><code>{{.Type}}</code></td><td>{{.Message}}</td></tr>
      {{end}}
    </tbody>
  </table>
</body>
</html>`))

func GenerateHTML(run *models.TestRun) ([]byte, error) {
	var buf bytes.Buffer
	if err := htmlTmpl.Execute(&buf, run); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}
