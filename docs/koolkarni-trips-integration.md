# Koolkarni-Trips Staging PostgreSQL Integration

## 1. Architecture
`Koolkarni-Trips` (staging app checkout, `DATABASE_URL`) → **Neon Free Tier PostgreSQL 16** (`koolkarni-trips-staging`, zero credit card) → **FailoverCheck `fc-agent`** (local host, DSN kept in `/etc/failovercheck/agent.json` or temp config, never sent to Cloudflare) → **FailoverCheck Cloud Control Plane** (Pages proxy → Worker → D1).

## 2. Schema Isolation
- `Koolkarni-Trips` business tables (`users`, `locations`, `hotels`, `room_types`, `hotel_reviews`, `cancellation_policies`, `real_places`, `real_airports`, etc.) reside in `public`.
- FailoverCheck creates and operates exclusively inside `failovercheck_lab.fc_workload_ops`, cleaning up only rows matching its `run_id`.

## 3. Supported vs. Unsupported Scenarios on Neon Free Single-Endpoint Staging
- **FC-06 (Read-Only Diagnostics):** Supported — verifies PostgreSQL 16 version, primary writeability (`pg_is_in_recovery() = false`), and reports `streaming_replicas = 0`.
- **FC-05 (Isolated Workload & Duplicate/Mismatch Check):** Supported — runs isolated writes in `failovercheck_lab.fc_workload_ops`, verifies `23505` duplicate rejection & payload-mismatch rejection, and cleans up its own rows (labelled idempotent-writes-only when no Toxiproxy is configured).
- **FC-01, FC-02, FC-03, FC-04, FC-07:** **Not supported** — Neon Free single-endpoint staging does not expose Patroni REST API, etcd DCS, HAProxy, Toxiproxy, or systemd primary unit control.
