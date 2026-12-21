# FailoverCheck

**PostgreSQL High-Availability Testing and Application Resilience Verification Platform**

FailoverCheck is a public, zero-login PostgreSQL HA laboratory. A visitor or recruiter can open the web control room, select an allowlisted database failure scenario, and trigger a **real Patroni-managed PostgreSQL primary-to-replica failover** on remote infrastructure—observing live WAL replication, etcd leader lease expiry, Patroni election, HAProxy routing, `pgxpool` recovery, and transaction outcome reconciliation.

## Problem Solved

PostgreSQL high availability is not proven merely because a standby can promote. Applications routinely fail during failover due to stale connection pools, writes routed to read-only nodes, or mishandled transactions whose commit outcome is uncertain after a TCP drop. FailoverCheck exercises the entire application-facing database path and records verifiable evidence.

## Architecture

All backend components run inside a single 512 MB container supervised by `s6` (for $0 Render Free compatibility):

- **PostgreSQL 15** (`pg-a` on `127.0.0.1:5432`, `pg-b` on `127.0.0.1:5433`) with WAL streaming replication (`pg_stat_replication` / `pg_stat_wal_receiver`)
- **Patroni 3.0.2** (`patroni-a` on `:8008`, `patroni-b` on `:8009`) managing leader election, `pg_rewind`, and safe rejoin
- **etcd v3.5.17** (`127.0.0.1:2379`) single-member DCS
- **HAProxy 2.6** (`127.0.0.1:6432`) routing primary traffic via Patroni HTTP `/primary` health checks
- **Toxiproxy v2.11.0** (`127.0.0.1:15432`) injecting controlled TCP interruptions and latency
- **Go 1.23 API** (`0.0.0.0:$PORT`) using `chi` and `jackc/pgx/v5` (`pgxpool`)
- **React 18 + TypeScript + Vite** static frontend

## Measured Resource Feasibility (512 MB Container)

Tested in Docker with `--memory=512m --memory-swap=512m`:
- **Steady-state ready cluster**: ~318.5 MB RSS
- **Peak during Patroni promotion + workload + rejoin**: ~318.6 MB RSS (~193 MB headroom below 512 MB)
- **Unexpected primary crash (`FC-01`)**: Patroni election ~10.1 s, first verified write recovery ~10.6 s, old primary rejoin ~3.2 s

## Known Limitations

- **Single-host laboratory**: PostgreSQL A, PostgreSQL B, and a single etcd member run in one container. It demonstrates real process failover and WAL replication, **not** multi-AZ, VM, or data-centre disaster recovery.
- **Render Free cold starts**: Sleeps after 15 minutes of inactivity (~60s wake-up). No automated keep-alive traffic is used.
- **Ephemeral history**: Server run records are in-memory per `boot_id`; visitors can download JSON/HTML/JUnit XML reports or save them locally in browser IndexedDB.

## Local Reproduction

```bash
docker compose up --build
```

Then open the frontend (`VITE_API_BASE_URL=http://localhost:8080`):
```bash
cd frontend && npm install && npm run dev
```

## Public Deployment Links

- **Frontend URL (Cloudflare Pages Free)**: https://failovercheck.pages.dev
- **Backend URL (Render Free Docker)**: https://failovercheck.onrender.com
- **GitHub Repository**: https://github.com/nachiketkul10-07/FailoverCheck
- **CI Workflow**: https://github.com/nachiketkul10-07/FailoverCheck/actions/runs/50819638647
