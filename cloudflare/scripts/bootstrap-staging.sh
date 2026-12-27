#!/usr/bin/env bash
set -euo pipefail

# Bootstrap free Cloudflare staging resources (D1, R2, Pages).
# Requires: CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID in environment, or `wrangler login`.

cd "$(dirname "$0")/../worker"

echo "1. Creating D1 database: failovercheck-staging"
npx wrangler d1 create failovercheck-staging || true

echo "2. Creating R2 bucket: failovercheck-reports-staging"
npx wrangler r2 bucket create failovercheck-reports-staging || true

echo "3. Creating Cloudflare Pages project: failovercheck-team-staging"
npx wrangler pages project create failovercheck-team-staging --production-branch=feat/cloudflare-native-team-agent || true

echo "Done. Update database_id in cloudflare/worker/wrangler.jsonc and set secrets:"
echo "  npx wrangler secret put GITHUB_CLIENT_ID --env staging"
echo "  npx wrangler secret put GITHUB_CLIENT_SECRET --env staging"
echo "  npx wrangler secret put SESSION_SECRET --env staging"
