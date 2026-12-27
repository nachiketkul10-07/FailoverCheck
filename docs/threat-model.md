# FailoverCheck Threat Model & Security Boundaries

## 1. Zero-Secret Cloud Guarantee
- Customer PostgreSQL DSNs, passwords, replication credentials, and Patroni/systemd configuration remain exclusively in `/etc/failovercheck/agent.json` (`0600`) on the customer host.
- The Worker (`sanitizeText`) and Go agent (`security.SanitizeError`) redact `postgres://` / `postgresql://` URIs, Bearer tokens, and `password=` parameters before persistence or logging.
- Customer SQL application row data is never read or uploaded to Cloudflare; tests run only in the isolated `fc_workload_ops` table and delete rows by `run_id`.

## 2. Authentication, Sessions & RBAC
- **GitHub OAuth:** Validates single-use expiring `oauth_states` records.
- **Sessions:** Stored as SHA-256 hashes in D1; issued in `HttpOnly; SameSite=Lax; Secure` cookies.
- **CSRF:** State-changing browser requests require a matching `X-CSRF-Token` header verified with constant-time comparison.
- **Multi-Tenant Isolation:** Every team route calls `requireTeamRole(DB, userId, teamId, minRole)` server-side. Cross-tenant reads/writes return `403`.
- **Two-Person Approval:** Destructive scenarios on environments with `require_two_person_approval=1` enter `pending_approval` and cannot be approved by the `requested_by` user.

## 3. Agent & Privilege Boundaries
- Enrollment uses a 24h single-use `fce_...` code stored as a SHA-256 hash; exchange yields a revocable `fca_...` Bearer token (also stored hashed).
- Agents poll outbound over HTTPS and execute only allowlisted scenario IDs. Arbitrary SQL and arbitrary shell commands are rejected.
## 4. Rate Limiting & Free-Tier Quotas
- Per-IP/per-actor `MemoryRateLimiter` provides best-effort per-isolate burst protection at the Cloudflare edge; it is not globally consistent across PoPs without paid Durable Objects.
- Global free-tier abuse protection is enforced in D1 via `enforceD1DailyWriteCap` and `enforceR2StorageCap` before writes/uploads.

