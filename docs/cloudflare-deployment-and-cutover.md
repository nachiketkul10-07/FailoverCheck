# Cloudflare Staging Deployment & Production Cutover Guide

## 1. Required GitHub / Cloudflare Configuration (Free Tier)
1. Run `cloudflare/scripts/bootstrap-staging.sh` (requires `wrangler login` or `CLOUDFLARE_API_TOKEN` + `CLOUDFLARE_ACCOUNT_ID`).
2. Copy the created `database_id` into `cloudflare/worker/wrangler.jsonc` under `env.staging.d1_databases[0].database_id`.
3. Configure Worker secrets via Wrangler:
   - `GITHUB_CLIENT_ID`
   - `GITHUB_CLIENT_SECRET`
   - `SESSION_SECRET` (random 32+ byte string)
4. Configure GitHub repository variables/secrets for `.github/workflows/cloudflare-team-ci.yml`:
   - Secrets: `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`
   - Variables: `CLOUDFLARE_STAGING_ENABLED=true`, `STAGING_WORKER_URL=https://failovercheck-api-staging.<subdomain>.workers.dev`

## 2. Staging Verification Checklist
- `GET /health/live` returns `200`.
- `GET /api/v1/health` returns `200` with `bindings: { d1: true, r2: true }`.
- GitHub OAuth sign-in creates a session cookie and `/api/v1/auth/me` returns user + CSRF token.
- Team creation, environment registration, agent enrollment, `fc-agent discover`, `fc-06-replication-health`, and R2 report download all succeed.

## 3. Production Cutover & Rollback
- Keep existing `failovercheck.pages.dev` and `failovercheck.onrender.com` untouched until staging passes all checks above.
- Cutover: create `failovercheck-prod` D1 & `failovercheck-reports-prod` R2, deploy Worker `--env production`, and update `failovercheck.pages.dev` `VITE_CLOUD_API_URL` to the production Worker URL.
- Rollback: redeploy previous `main` commit on Cloudflare Pages and re-point `VITE_API_BASE_URL` if needed.
