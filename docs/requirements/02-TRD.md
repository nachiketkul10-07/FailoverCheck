FAILOVERCHECK

Technical Requirements Document (TRD)

System architecture, technology choices, runtime behavior, APIs, security, observability and hosting constraints

Document purpose

System architecture, technology choices, runtime behavior, APIs, security, observability and hosting constraints. This document is one part of the six-document FailoverCheck baseline. The six documents are intended to be read together and maintained as a coordinated specification.

Document control

Contents

1. Architecture and design principles

2. Deployment topology and feasibility

3. Technology stack and runtime

4. Cluster bootstrap and process supervision

5. Failover execution architecture

6. API and event delivery

7. Security and abuse controls

8. Observability, persistence and recovery

9. Testing and technical acceptance

10. References and decisions

1. Architecture and design principles

FailoverCheck uses a static frontend and a single constrained remote backend container. The frontend is hosted independently from the backend. The backend coordinates a disposable test cluster consisting of actual PostgreSQL, Patroni, etcd, HAProxy and Toxiproxy processes. The application is intentionally a small portfolio laboratory, not a production database service.

Figure 1. Logical deployment architecture. The Render container boundary contains the public API and the disposable database lab.

API contract first: backend OpenAPI is authoritative; frontend types are generated or contract-checked.

Single-host topology: node processes are separate but share one underlying Render host.

Ephemeral test data: each service boot creates a fresh cluster.

No external persistent database, object storage, queue or analytics vendor.

Public request boundary is narrow: scenario ID and bounded parameters only.

All infrastructure operations have explicit timeouts, cancellation and cleanup.

2. Deployment topology and feasibility

2.1 Hosting constraints and policy

Render Free service may cold-start for approximately one minute after idle. The frontend must show waking/initializing state; no fake keep-alive traffic is allowed.

Local filesystem changes are lost on spin-down, restart or redeploy. Use ephemeral cluster initialization and bounded in-memory run history.

Amplify Basic is listed at $0/month with monthly usage allowances; Basic usage pauses when allowances are reached. Do not enable paid AWS services, WAF, Route 53, Lambda, RDS, S3, API Gateway or overages.

AWS signup may require extra verification. If payment-card details are requested, stop and use Cloudflare Pages Free for static hosting instead.

Public GitHub runner standard hosted VMs are free for public repositories. Use them for CI only.

3. Technology stack and runtime

Version policy: do not embed floating `latest` tags in the final deployment. At implementation time, consult upstream compatibility matrices, choose a mutually compatible supported release set, pin Docker image digests/tags and dependency lockfiles, and record the tested matrix in `docs/versions.md`.

4. Cluster bootstrap and process supervision

Container entrypoint runs a real init/process supervisor as PID 1. The Go API binds to 0.0.0.0:$PORT early and reports `initializing` until dependencies are ready.

Start etcd and verify its health before starting Patroni.

Start initial primary through Patroni; verify leader status and PostgreSQL `pg_is_in_recovery() = false`.

Start replica through Patroni; wait for streaming state and verify `pg_stat_wal_receiver` and primary `pg_stat_replication`.

Start HAProxy and verify its backend health maps to the current Patroni leader.

Configure Toxiproxy only after stable routing is ready.

Run baseline transaction through the same endpoint used by application tests.

API readiness becomes `ready` only when all required checks pass. Liveness remains independent of cluster readiness.

4.1 Process lifecycle

5. Failover execution architecture

Figure 2. Server-controlled test lifecycle; each phase is confirmed by backend observations.

5.1 Primary crash sequence

Acquire global execution mutex and verify cluster readiness/resource headroom.

Record initial boot ID, primary/replica roles, timeline and LSN observations.

Start a small bounded workload with unique operation IDs.

Terminate only the controlled primary PostgreSQL/Patroni process group using a predefined supervisor action.

Keep etcd and replica available; wait for Patroni election and promotion within bounded timeout.

Verify via Patroni REST API and PostgreSQL role query that the replica is now primary.

Verify HAProxy routes to new primary and rejects the stale/dead target.

Using the existing logical endpoint/pool, perform verified write and read-back.

Record actual errors, latencies, operation outcomes, LSN and cleanup events.

Attempt safe restoration to a healthy two-node topology or mark the lab blocked if recovery is unsafe.

5.2 Recovery time definition

The first successful write must use the same application-facing HAProxy endpoint and logical connection configuration as the workload. Report failure count and uncertain commit outcomes separately. Do not equate failed client responses with lost database commits.

6. API and event delivery

6.1 Event envelope

7. Security and abuse controls

Strict CORS to the exact deployed frontend origin; development origin allowed only in development.

No credentials, arbitrary SQL, shell commands, external database URLs or user-defined fault scripts.

Per-IP token bucket with short-lived hashed IP identifiers and a global one-run semaphore.

Scenario allowlist, parameter min/max, maximum runtime and cooldown.

Management ports remain loopback-only; API exposes only pre-approved orchestration operations.

No secrets in frontend build variables. Backend internal credentials generated at boot and never returned.

Public logs must omit secret values, raw IP addresses and sensitive environment data.

Use structured errors and do not expose raw stack traces.

8. Observability, persistence and recovery

Render Free has ephemeral local storage; the backend must not promise durable server-side run history. Store only bounded recent run records in memory during the current boot, attach a boot ID to all data, and expose reset semantics. Visitors may save downloaded reports in IndexedDB in their own browser. The cluster is disposable and rebuilt from a clean bootstrap after service restarts.

9. Testing and technical acceptance

Unit tests cover run state machine, validation, cancellation, metric aggregation, report serialization and rate limiting.

Integration tests use actual PostgreSQL/Patroni/etcd/HAProxy/Toxiproxy processes, not mocked roles.

End-to-end tests trigger a real failover, verify SQL role, routing and write/read recovery.

Security tests reject arbitrary command/SQL, unsupported scenario IDs, oversized options, parallel runs and disallowed origins.

Deployment tests confirm Render boot state, actual process resource consumption, cold-start state and three consecutive failover runs.

Frontend tests verify every live metric is API-derived and unavailable states are truthful.

10. References and technical decisions
