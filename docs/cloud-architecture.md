# FailoverCheck Cloud-Native Team Architecture

## 1. Two-Plane Separation
FailoverCheck separates the **Cloud Control Plane** (100% Cloudflare Free tier) from the **Customer Execution Plane** (native Linux `fc-agent` binary):

- **Cloud Control Plane (Cloudflare):**
  - **Cloudflare Pages:** Hosts the React + TypeScript control room (`frontend/`).
  - **Cloudflare Workers (`cloudflare/worker/`):** Stateless HTTP API handling GitHub OAuth sessions, CSRF protection, RBAC (`owner > admin > operator > viewer`), environment registry, agent enrollment, job lease coordination, and R2 report access.
  - **Cloudflare D1:** Relational SQLite store (`migrations/0001_initial.sql`) for users, teams, memberships, invitations, environments, agents, jobs, job events, report metadata, audit logs, and daily usage counters.
  - **Cloudflare R2:** Private object storage for JSON, HTML, and JUnit XML evidence reports under tenant-scoped keys (`teams/<team_id>/jobs/<job_id>/report.<ext>`).
- **Customer Execution Plane (`cmd/fc-agent/`):**
  - Runs as an unprivileged native Linux systemd service (`fc-agent`).
  - Connects outbound over HTTPS to the Cloudflare Worker (no public inbound ports, no Docker required).
  - Keeps PostgreSQL DSNs, passwords, and Patroni/HAProxy/Toxiproxy URLs strictly on the customer host (`/etc/failovercheck/agent.json`, `0600`).

## 2. Capability & Scenario Matrix
| Scenario | Read-Only / Destructive | Required Capabilities |
|---|---|---|
| `fc-06-replication-health` | Read-only | `postgres_connected` |
| `fc-05-tx-uncertainty` | Isolated lab writes | `postgres_connected` |
| `fc-02-planned-switchover` | Destructive (staging/dev + approval) | `postgres_connected`, `has_replica`, `has_patroni` |
| `fc-01-primary-crash` | Destructive (staging/dev + approval) | `postgres_connected`, `has_replica`, `has_patroni`, `has_failover_adapter` |
| `fc-03-network-interruption` | Destructive (staging/dev + approval) | `postgres_connected`, `has_toxiproxy` |
| `fc-04-network-latency` | Destructive (staging/dev + approval) | `postgres_connected`, `has_toxiproxy` |
| `fc-07-dcs-isolation` | Destructive (staging/dev + approval) | `postgres_connected`, `has_patroni`, `has_etcd`, `has_dcs_isolation_adapter` |

## 3. Free-Tier Safeguards
- R2 storage cap enforced in Worker (`FREE_TIER_R2_MAX_BYTES`, default 1 GB staging / 5 GB prod, below 10 GB free tier).
- D1 daily write cap enforced in Worker (`FREE_TIER_D1_DAILY_WRITES_CAP`, default 80,000/day, below 100,000/day free tier).
- No Cloudflare Containers, Durable Objects, or paid add-ons.
