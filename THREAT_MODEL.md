# Threat Model

## Public Exposure & Trust Boundaries

FailoverCheck is intentionally public with **no recruiter login**. Because `POST /api/v1/runs` triggers real database process termination and fault injection inside the laboratory container, the API enforces strict server-side boundaries.

## Controls Implemented

1. **No Arbitrary Inputs**:
   - `POST /api/v1/runs` uses `json.Decoder.DisallowUnknownFields()` and validates `scenario_id` against a fixed server allowlist (`fc-01-primary-crash` .. `fc-06-replication-health`).
   - Concurrency (`1..6`), duration (`5..30s`), and latency (`50..1500ms`) are clamped to server-defined bounds.
   - No arbitrary SQL, shell commands, external DSNs, or user-supplied PIDs are accepted.
2. **Global Execution Lock & Cooldown**:
   - Only one test run can execute globally at any time (`409 conflict` otherwise).
   - A 15-second post-run cooldown (`429`) prevents back-to-back resource exhaustion.
   - Memory headroom preflight rejects runs if container free memory drops below 48 MB.
3. **Rate Limiting & Proxy IP Handling**:
   - Per-IP token-bucket rate limiters (120 req/min read, 12 req/min write) keyed by truncated SHA-256 of client IP.
   - `X-Forwarded-For` is trusted only when `TRUST_PROXY_HEADERS=true` (Render edge), reading the rightmost proxy-appended IP.
4. **Loopback Isolation & Secret Hygiene**:
   - PostgreSQL, Patroni REST, etcd, HAProxy stats, and Toxiproxy admin bind strictly to `127.0.0.1`.
   - Internal database passwords are generated from `/dev/urandom` at container boot, never committed, never returned in API responses, and redacted by `security.SanitizeError`.
5. **Transport & Browser Controls**:
   - Strict CORS allowlist (`CORS_ALLOW_ORIGINS`), `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Content-Type: application/json` enforcement on `POST`, and 16 KB max request body.
