# Cloudflare Staging Deployment & Production Cutover Guide

## 1. Canonical Deployment Architecture
- **Frontend:** Cloudflare Pages (`failovercheck-team-staging.pages.dev` for staging, `failovercheck.pages.dev` for production) with Pages Functions proxy (`frontend/functions/api/[[path]].ts`) using server-side `WORKER_API_URL` (no `VITE_CLOUD_API_URL` public override).
- **API & Storage:** Cloudflare Worker (`failovercheck-api-staging` / `failovercheck-api-prod`) + D1 (`failovercheck-staging` / `failovercheck-prod`), using D1 bounded artifact storage (`0002_report_artifacts.sql`) so no R2 billing/payment card is required.

## 2. Staging Setup & Verification
1. Run `cloudflare/scripts/bootstrap-staging.sh` (provisions D1 and Pages only; zero R2, fails loudly if any resource creation fails).
2. Apply D1 migrations remotely (`0001_initial.sql`, `0002_report_artifacts.sql`, `0003_d1_artifact_naming.sql`).
3. Set encrypted Worker secrets via `npx.cmd wrangler secret put <NAME> --env staging`: `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, `SESSION_SECRET`.
4. Set `WORKER_API_URL` on the Cloudflare Pages project to the deployed staging Worker URL.
5. Configure the staging GitHub OAuth App with homepage `https://failovercheck-team-staging.pages.dev` and callback `https://failovercheck-team-staging.pages.dev/api/v1/auth/github/callback`.

## 3. Production Cutover Plan (Requires Separate Approval)
Note: **PR #1 (`feat/engineering-upgrade-v2`) has already been merged.** Deploying this Cloudflare-native platform requires opening and merging a **new PR from `feat/cloudflare-native-team-agent` to `main`**.
1. Create production D1 (`failovercheck-prod`), apply `0001_initial.sql`, `0002_report_artifacts.sql`, and `0003_d1_artifact_naming.sql`, and update `env.production.d1_databases[0].database_id` in `cloudflare/worker/wrangler.jsonc`.
2. Create a production GitHub OAuth App (`https://failovercheck.pages.dev` and `https://failovercheck.pages.dev/api/v1/auth/github/callback`) and set `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, `SESSION_SECRET` on `--env production`.
3. Deploy `failovercheck-api-prod` and set `WORKER_API_URL` on the `failovercheck` Pages project.
4. Merge the new PR (`feat/cloudflare-native-team-agent` → `main`) only after explicit approval.
5. **Rollback:** Revert the merge commit on `main` and redeploy Pages.
