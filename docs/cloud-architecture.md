# FailoverCheck Cloud-Native Team Architecture

## 1. Two-Plane Separation (100% No-Card Cloudflare Free Tier)
FailoverCheck separates the **Cloud Control Plane** (Cloudflare Pages + Pages Functions + Workers + D1) from the **Customer Execution Plane** (native Linux `fc-agent` binary):

- **Cloud Control Plane (Cloudflare Free, No Payment Card):**
  - **Cloudflare Pages + Pages Functions (`frontend/functions/api/[[path]].ts`):** Hosts the React control room and proxies same-origin `/api/*` requests server-side via `WORKER_API_URL` (keeping `HttpOnly` OAuth session cookies first-party).
  - **Cloudflare Workers (`cloudflare/worker/`):** Handles GitHub OAuth, CSRF validation, RBAC (`owner > admin > operator > viewer`), environment registry, atomic agent enrollment, conditional job leases, and report comparison.
  - **Cloudflare D1:** Relational SQLite store (`0001_initial.sql`, `0002_report_artifacts.sql`, `0003_d1_artifact_naming.sql`) for metadata and bounded report artifacts (`512 KB` per artifact, `50 MB` application safety cap — no R2 payment card required).
- **Customer Execution Plane (`cmd/fc-agent/`):**
  - Runs as an unprivileged native Linux systemd service (`fc-agent`), polling outbound over HTTPS (`POST /api/agent/poll` every `30s` by default, with exponential backoff + jitter and hash-deduplicated discovery every `300s`).
  - Keeps PostgreSQL DSNs, passwords, and Patroni/HAProxy/Toxiproxy URLs strictly on the customer host (`/etc/failovercheck/agent.json`, `0600`).
  - Isolates all non-read-only test tables inside a dedicated PostgreSQL schema (`failovercheck_lab.fc_workload_ops`, configurable via `lab_schema` with strict identifier validation `^[a-z][a-z0-9_]{0,31}$`).

## 2. Cloudflare Free Account Limits vs. Application Thresholds
- **Cloudflare Account Limits (Free Tier):** `500 MB` max per D1 database, `5 GB` aggregate account D1 storage, `100,000` rows written/day account-wide, `100,000` Worker requests/day.
- **Application Safety Thresholds:** `512 KB` max per artifact, `50 MB` total D1 artifact cap (`FREE_TIER_D1_ARTIFACTS_MAX_BYTES`), `80,000` estimated D1 writes/day (`FREE_TIER_D1_DAILY_WRITES_CAP`, leaving a `20,000`-row margin).
- **Important Limitation:** `usage_counters` tracks estimated writes performed by this application (including `+1` for each usage-counter upsert); it cannot guarantee account-wide quota compliance if other Cloudflare Workers/databases share the same account.

## 3. Agent Polling & Operating Budget Estimate (Measured Formula)
At default `poll_interval_sec = 30` and `discovery_interval_sec = 300`:
- **Idle poll requests:** `2,880` `POST /api/agent/poll` requests/day per connected agent.
- **D1 writes per idle poll:** `2` rows (`agents` + `environments` update) + `1` row (`usage_counters` upsert) = `3` estimated rows/poll = `8,640` rows/day per idle agent.
- **Discovery updates:** `1` D1 write only when topology hash changes (or every `300s` if changed), ~`1`–`20`/day in steady state.
- **Active test overhead:** ~`10–40` Worker requests and `~30–100` D1 rows per executed job (events, report artifacts, completion, audit log), plus dashboard reads.
- **Estimate:** Under these assumptions, `1` idle agent consumes ~`2.9%` of the daily Worker request allowance and ~`8.6%` of the daily D1 write allowance; `3`–`4` continuously connected agents plus moderate dashboard/test activity fit within `80,000` estimated writes/day, whereas `10+` agents or shorter poll intervals require increasing `poll_interval_sec` (e.g. `60s`–`120s`). Never assume unlimited free usage.

## 4. Verification Scope & Honest Capability Matrix
- **Live Staging Verified:** GitHub OAuth login, `HttpOnly` session cookies, team creation, invitations, environment registration, and agent enrollment/heartbeat/claim against Cloudflare staging.
- **CI Native Linux Integration Verified:** Native Linux PostgreSQL primary + streaming replica (`pg_basebackup`, no Docker) with `wrangler pages dev` same-origin proxy + `fc-agent` executing **FC-06** (read-only diagnostics) and **FC-05** (isolated `failovercheck_lab.fc_workload_ops` idempotent writes + duplicate/mismatch checks).
- **External Application Integration (`Koolkarni-Trips`):** Dedicated Neon Free staging PostgreSQL (`koolkarni-trips-staging`), verifying schema initialization, app connectivity, **FC-06** & **FC-05** in `failovercheck_lab`, and unchanged business tables.
- **Unsupported Destructive Scenarios Without HA Adapters:** **FC-01**, **FC-02**, **FC-03**, **FC-04**, **FC-07** require customer-side Patroni/systemd/Toxiproxy infrastructure, explicit staging opt-in, and two-person approval.
