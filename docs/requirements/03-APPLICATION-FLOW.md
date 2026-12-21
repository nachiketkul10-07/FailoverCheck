FAILOVERCHECK

Application Flow Specification

Navigation map, recruiter journeys, test lifecycle, state transitions, exception handling and acceptance tests

Document purpose

Navigation map, recruiter journeys, test lifecycle, state transitions, exception handling and acceptance tests. This document is one part of the six-document FailoverCheck baseline. The six documents are intended to be read together and maintained as a coordinated specification.

Document control

Contents

1. Roles and navigation model

2. Public entry and readiness journey

3. Scenario selection and preflight

4. Test execution and progress journey

5. Results, analytics and report journey

6. Recovery and exception flows

7. State models

8. Flow acceptance tests

1. Roles and navigation model

1.1 Navigation map

Figure 1. High-level public visitor journey from scenario selection to evidence-backed report.

2. Public entry and readiness journey

2.1 Status presentation rules

3. Scenario selection and preflight

Visitor chooses a scenario card from the API-provided catalog.

Scenario detail explains what will fail, expected disruption, duration bound and what will be measured.

Visitor selects bounded options such as client count/workload duration from server-provided limits.

Frontend submits scenarioId and options; it never submits shell text, SQL, arbitrary URLs or command strings.

Backend checks cluster readiness, active-run lock, cooldown, rate limit and resource headroom.

Backend returns accepted runId or a structured conflict/capacity/validation error.

4. Test execution and progress journey

4.1 Primary failure and promotion

4.2 Live progress behavior

Use server event sequence numbers; frontend may poll run detail and events with a bounded interval or use SSE if it remains reliable through Render.

Deduplicate events by runId + sequence. Display event time in local timezone while preserving UTC in report.

A network interruption between browser and API must not cancel a server run automatically. Reconnect and fetch current snapshot.

Cancellation is available only in safe phases. The backend defines cancellation semantics and cleanup.

Do not animate progress as a fabricated percentage; present phase labels and actual elapsed time.

5. Results, analytics and report journey

After completion, fetch the final run snapshot and report manifest.

Show outcome, recovery time, errors, confirmed writes, uncertain transaction count, duplicate operations, role changes and cleanup status.

Visitor can inspect timeline and actual event evidence.

Visitor can download JSON, HTML or JUnit XML.

Optional Save to this browser writes the report into IndexedDB, clearly labelled browser-local.

Analytics page queries only current backend boot metrics and actual completed runs; browser-saved reports are shown as a separate visitor-local dataset.

5.1 Report state

6. Recovery and exception flows

7. State models

8. Flow acceptance tests
