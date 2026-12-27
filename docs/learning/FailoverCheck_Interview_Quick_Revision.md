# FailoverCheck — Interview Quick-Revision Sheet

## 1. Elevator Pitch (30 Seconds)
FailoverCheck is a public, zero-login **PostgreSQL High-Availability & Application Resilience Laboratory** hosted on **$0 free tiers** (Cloudflare Pages Free + Render Free 512 MB Docker). Visitors trigger real Patroni-managed failovers, network drops, latency spikes, and DCS isolation against two PostgreSQL 15 instances, observing WAL streaming, HAProxy routing, `pgxpool` recovery, and transaction reconciliation.

## 2. Core Architecture & Ports (All Internal Bind to `127.0.0.1`)
- **Frontend**: React 18 + TypeScript + Vite + TanStack Query + IndexedDB (`https://failovercheck.pages.dev`)
- **Backend API**: Go 1.23 (`chi`, `pgxpool`) on `0.0.0.0:$PORT` (`https://failovercheck.onrender.com`)
- **Toxiproxy**: `pg` proxy `:15432 -> :6432` | `dcs` proxy `:12379 -> :2379` (PR #1) | admin `:8474`
- **HAProxy**: Writer `:6432` (`GET /primary`) | Reader `:6433` (`GET /replica`, PR #1) | stats `:7000`
- **PostgreSQL 15**: `pg-a` `:5432` | `pg-b` `:5433` (`shared_buffers=16MB`, `max_connections=25`)
- **Patroni 3.0.2**: `patroni-a` `:8008` | `patroni-b` `:8009` (`loop_wait=2s`, `retry_timeout=3s`, `ttl=10s` -> `2+2*3 = 8 <= 10`, 2s margin)
- **etcd v3.5.17**: `:2379` (1-member DCS, `--advertise-client-urls http://127.0.0.1:12379` on PR #1)
- **Process Supervisor**: `s6-svscan` (PID 1, running all 6 services under `postgres` UID)

## 3. Scenarios
- **FC-01**: Unexpected primary crash (`s6-svc -o` + `SIGKILL` -> 10s lease expiry -> promote -> HAProxy -> SQL -> `pg_rewind` rejoin)
- **FC-02**: Planned switchover (HAProxy session drain + `POST /switchover` -> graceful handoff)
- **FC-03**: TCP interruption (Toxiproxy `:15432` off 3s -> `pgxpool` recovery)
- **FC-04**: Latency injection (Toxiproxy latency + jitter -> P50/P95/P99 shift)
- **FC-05**: Uncertain transaction reconciliation (`operation_id UUID PK` + `payload_hash` + `23505` duplicate rejection)
- **FC-06**: Replication health & R/W routing (`pg_stat_replication` + `:6433` `SQLSTATE 25006` read-only check)
- **FC-07** (PR #1): DCS isolation (Toxiproxy `dcs` `:12379` off -> verifies primary self-fences to read-only & replica does not promote)

## 4. Real Measured Numbers
- **Render Free (`main`)**: 3 consecutive `FC-01` runs passed (`1c491cd7`: 9,513 ms election / 9,196 ms RTO; `c4590385`: 11,105 ms / 10,999 ms; `d9c992a5`: 9,294 ms / 9,192 ms); `0.15` CPU cores; `359.8 MB` peak RAM.
- **PR #1 512 MB Integration Suite**: `FC-01` (10,199 ms RTO), `FC-02` (167 ms RTO), `FC-07` (8,653 ms DCS recovery); `8/8` safety invariants, `consistency=true`, `reader_25006=true`, `176 MB` working set.

## 5. Compulsory Honest Limitations (Say These Clearly!)
1. **Single-host lab**: All processes share one container; does not survive host/AZ failure.
2. **1-member etcd**: Not a fault-tolerant Raft quorum (optional 3-node lab in `docker-compose.etcd3.yml`).
3. **Async WAL**: Can lose acknowledged writes if primary crashes before WAL reaches standby (measured via RPO).
4. **Render Free**: Sleeps after 15m idle (~60s cold start); ephemeral filesystem (history is per-boot; save reports in IndexedDB).
