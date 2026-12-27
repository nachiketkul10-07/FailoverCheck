# FailoverCheck Cloud-Native Team Architecture

## 1. Two-Plane Separation (100% No-Card Cloudflare Free Tier)
FailoverCheck separates the **Cloud Control Plane** (Cloudflare Pages + Pages Functions + Workers + D1) from the **Customer Execution Plane** (native Linux `fc-agent` binary):

- **Cloud Control Plane (Cloudflare Free, No Payment Card):**
  - **Cloudflare Pages + Pages Functions (`frontend/functions/api/[[path]].ts`):** Hosts the React control room and proxies same-origin `/api/*` requests server-side via `WORKER_API_URL` (keeping `HttpOnly` OAuth session cookies first-party).
  - **Cloudflare Workers (`cloudflare/worker/`):** Handles GitHub OAuth, CSRF validation, RBAC (`owner > admin > operator > viewer`), environment registry, atomic agent enrollment, conditional job leases, and report comparison.
  - **Cloudflare D1:** Relational SQLite store (`0001_initial.sql`, `0002_report_artifacts.sql`) for metadata and bounded report artifacts (`512 KB` per artifact, `50 MB` total safety cap within D1's 5 GB Free tier — no R2 payment card required).
- **Customer Execution Plane (`cmd/fc-agent/`):**
  - Runs as an unprivileged native Linux systemd service (`fc-agent`), polling outbound over HTTPS (`POST /api/agent/poll` every `15s` by default, with exponential backoff + jitter and hash-deduplicated discovery every `300s`).
  - Keeps PostgreSQL DSNs, passwords, and Patroni/HAProxy/Toxiproxy URLs strictly on the customer host (`/etc/failovercheck/agent.json`, `0600`).

## 2. Verification Scope & Honest Capability Matrix
- **Live Staging Verified:** GitHub OAuth login, `HttpOnly` session cookies, team creation, invitations, environment registration, and agent enrollment/heartbeat/claim against Cloudflare staging.
- **CI Native Linux Integration Verified:** Native Linux PostgreSQL primary + streaming replica (`pg_basebackup`, no Docker) with `fc-agent` executing **FC-06** (read-only diagnostics) and **FC-05** (isolated `fc_workload_ops` idempotent writes + duplicate/mismatch checks).
- **Live Customer Failover Execution:** Not claimed as verified in staging; destructive scenarios (**FC-01**, **FC-02**, **FC-03**, **FC-04**, **FC-07**) require customer-side Patroni/systemd/Toxiproxy adapters, explicit staging opt-in, and two-person approval.
- **FC-05 Scope:** Runs isolated idempotent writes and duplicate/payload-mismatch checks in `fc_workload_ops`; ambiguous-commit fault injection runs only when Toxiproxy is configured.

## 3. Free-Tier Request & Storage Budget
- **Default agent polling (`poll_interval_sec = 15`, combined `/api/agent/poll`):** ~`5,760` Worker requests/day and ~`11,520–17,280` D1 writes/day per connected agent.
- **Realistic Free-tier capacity:** Suitable for small teams operating **1–5 connected agents** within Cloudflare Free limits (`100,000` Worker requests/day, `100,000` D1 writes/day, `5 GB` D1 storage). Usage is bounded by `FREE_TIER_D1_DAILY_WRITES_CAP` (`80,000`/day) and `FREE_TIER_D1_ARTIFACTS_MAX_BYTES` (`50 MB`).
