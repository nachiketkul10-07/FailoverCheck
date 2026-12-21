# Architecture

## Overview

FailoverCheck separates a static React SPA frontend from a single-container Go + PostgreSQL HA laboratory backend.

```
Browser (React + TanStack Query + IndexedDB)
   │ HTTPS (Strict CORS allowlist)
   ▼
Go HTTP API (0.0.0.0:$PORT)
   ├── /health/live  (process liveness, independent of DB)
   ├── /api/v1/status, /scenarios, /runs, /metrics, /cluster/topology
   │
   ├── pgxpool ──► Toxiproxy (127.0.0.1:15432) ──► HAProxy (127.0.0.1:6432)
   │                                                    ├──► PostgreSQL A (127.0.0.1:5432)
   │                                                    └──► PostgreSQL B (127.0.0.1:5433)
   │
   └── s6-svc / Patroni REST API
         ├── Patroni A (127.0.0.1:8008) ◄──► etcd v3 (127.0.0.1:2379)
         └── Patroni B (127.0.0.1:8009) ◄──► etcd v3 (127.0.0.1:2379)
```

## Process Supervision & Crash Semantics

`s6-svscan` runs as PID 1 and supervises `etcd`, `patroni-a`, `patroni-b`, `haproxy`, `toxiproxy`, and `api`.

For **FC-01 (Unexpected Primary Failure)**, the Go orchestrator:
1. Calls `s6-svc -o /run/service/patroni-<leader>` so `s6` suppresses automatic restart during election.
2. Sends `SIGKILL` to the Patroni agent and its managed PostgreSQL processes so the etcd leader lock is *not* gracefully released.
3. Waits for the 10-second etcd TTL to expire and the surviving Patroni agent to win election and promote the replica.
4. Verifies HAProxy routes to the new primary and `pgxpool` executes a verified SQL write/read-back.
5. Restarts the failed Patroni service (`s6-svc -u`) so it rejoins via `pg_rewind` as a streaming replica.

## Limitations

- Single-host container: does not survive host or availability-zone failure.
- Single etcd member: not an HA etcd quorum.
- Ephemeral filesystem: each container boot initializes a fresh cluster with random internal credentials and a new `boot_id`.
