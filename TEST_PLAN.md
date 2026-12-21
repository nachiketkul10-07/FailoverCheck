# Test Plan

## 1. Go Unit & Security Tests (`go test -v -race ./...`)
- `internal/security`: DSN secret redaction, strict CORS origin allow/block, per-IP token bucket rate limiting.
- `internal/reports`: JSON, HTML, and JUnit XML report serialization.
- `internal/api`: Liveness independence from DB readiness, rejection of non-JSON `POST`, unknown JSON fields (SQL/shell injection attempts), disallowed scenario IDs, and `503 cluster_not_ready` before cluster readiness.

## 2. Frontend Tests (`npm test && npm run build`)
- Vitest + Testing Library verification that offline/unreachable backend renders truthful `API OFFLINE` state without fabricated metrics.
- TypeScript strict check (`tsc -b`) and Vite production bundle verification.

## 3. Container Integration & Resource Feasibility (`--memory=512m --memory-swap=512m`)
- Boot single-container image under strict 512 MB cgroup limit.
- Verify `etcd` -> `patroni-a` primary -> `patroni-b` replica -> `pg_stat_replication` streaming -> HAProxy -> Toxiproxy -> `pgxpool` baseline SQL.
- Execute `fc-01-primary-crash` via `POST /api/v1/runs` and verify:
  - `state == "completed"`
  - `original_leader == "pg-a"` -> `promoted_leader == "pg-b"`
  - `sql_verified == true`
  - `cleanup_status == "healthy"`
  - `memory.peak` below 430 MB target.
- Verify JSON, HTML, and JUnit XML report downloads.
