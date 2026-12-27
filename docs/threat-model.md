# FailoverCheck Threat Model & Security Boundaries

## 1. Zero-Secret Cloud Guarantee
- Customer PostgreSQL DSNs, passwords, replication credentials, and Patroni/systemd configuration remain exclusively in `/etc/failovercheck/agent.json` (`0600`) on the customer host.
- The Worker (`sanitizeText`) and Go agent (`security.SanitizeError`) redact `postgres://` / `postgresql://` URIs, Bearer tokens, and `password=` parameters before persistence or logging.
- Customer SQL application row data is never read or uploaded to Cloudflare; tests run only in the isolated `fc_workload_ops` table and delete rows by `run_id`.

## 2. Authentication, Sessions & RBAC
- **GitHub OAuth:** Validates single-use expiring `oauth_states` records via same-origin Pages Functions proxy (`HttpOnly; SameSite=Lax; Secure` cookies).
- **CSRF:** State-changing browser requests require a matching `X-CSRF-Token` header verified with constant-time comparison.
- **Multi-Tenant Isolation:** Every team route enforces `requireTeamRole(DB, userId, teamId, minRole)` server-side; cross-tenant reads/writes return `403`.
- **Two-Person Approval:** Destructive scenarios on environments with `require_two_person_approval=1` enter `pending_approval` and cannot be approved by the `requested_by` user.

## 3. Agent & Job Lease Security
- Enrollment uses a 24h single-use `fce_...` code exchanged atomically (`WHERE enrollment_code_hash = ? AND token_hash IS NULL`) for a revocable `fca_...` Bearer token (stored SHA-256 hashed).
- Job events, artifact uploads, and job completions require conditional SQL checks on `agent_id`, `lease_token_hash`, `lease_expires_at > now`, and `status IN ('leased', 'running')`. Cancelling a job clears its lease immediately and deletes partial artifacts.
- `RestrictedSystemdAdapter` is disabled by default (`allow_privileged_failover: false`) and validates unit names against `^[a-zA-Z0-9._@-]+$`.

## 4. Rate Limiting & Free-Tier Quotas
- Per-IP/per-actor `MemoryRateLimiter` provides best-effort per-isolate burst protection at the Cloudflare edge; it is not globally consistent across PoPs without paid Durable Objects.
- Global free-tier abuse protection is enforced in D1 via `enforceD1DailyWriteCap` (`80,000` writes/day) and `enforceD1ArtifactStorageCap` (`50 MB` total, `512 KB` per artifact, with post-insert rollback on concurrent overrun).
