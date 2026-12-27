#!/usr/bin/env bash
set -euo pipefail

# Idempotent bootstrap for Cloudflare Free staging resources (D1, R2, Pages).
# Never masks failures with `|| true`. Requires `wrangler login` or
# CLOUDFLARE_API_TOKEN + CLOUDFLARE_ACCOUNT_ID.

cd "$(dirname "$0")/../worker"

D1_NAME="failovercheck-staging"
R2_NAME="failovercheck-reports-staging"
PAGES_NAME="failovercheck-team-staging"

echo "1. Checking Cloudflare authentication..."
npx wrangler whoami

echo "2. Checking / creating D1 database: $D1_NAME"
D1_LIST_JSON="$(npx wrangler d1 list --json)"
D1_ID="$(python3 -c '
import json, sys
items = json.loads(sys.stdin.read())
for d in items:
    if d.get("name") == sys.argv[1]:
        print(d.get("uuid") or d.get("id") or "")
        break
' "$D1_NAME" <<< "$D1_LIST_JSON")"

if [[ -z "$D1_ID" ]]; then
  echo "Creating D1 database $D1_NAME..."
  npx wrangler d1 create "$D1_NAME"
  D1_LIST_JSON="$(npx wrangler d1 list --json)"
  D1_ID="$(python3 -c '
import json, sys
items = json.loads(sys.stdin.read())
for d in items:
    if d.get("name") == sys.argv[1]:
        print(d.get("uuid") or d.get("id") or "")
        break
' "$D1_NAME" <<< "$D1_LIST_JSON")"
fi

if [[ -z "$D1_ID" ]]; then
  echo "ERROR: Failed to resolve D1 database_id for $D1_NAME" >&2
  exit 1
fi
echo "Verified D1 $D1_NAME -> $D1_ID"

echo "3. Checking / creating R2 bucket: $R2_NAME"
if npx wrangler r2 bucket list | grep -qE "(^|[[:space:]])$R2_NAME([[:space:]]|$)"; then
  echo "Verified existing R2 bucket $R2_NAME"
else
  echo "Creating R2 bucket $R2_NAME..."
  npx wrangler r2 bucket create "$R2_NAME"
fi

echo "4. Checking / creating Cloudflare Pages project: $PAGES_NAME"
if npx wrangler pages project list | grep -q "$PAGES_NAME"; then
  echo "Verified existing Pages project $PAGES_NAME"
else
  echo "Creating Pages project $PAGES_NAME..."
  npx wrangler pages project create "$PAGES_NAME" --production-branch=feat/cloudflare-native-team-agent
fi

echo "5. Updating staging database_id in wrangler.jsonc..."
python3 -c '
import pathlib, sys
p = pathlib.Path("wrangler.jsonc")
txt = p.read_text()
old = "\"database_id\": \"REPLACE_WITH_STAGING_D1_ID\""
new = f"\"database_id\": \"{sys.argv[1]}\""
if old in txt:
    p.write_text(txt.replace(old, new, 1))
    print("Updated wrangler.jsonc with staging D1 database_id")
elif new in txt:
    print("wrangler.jsonc already contains staging D1 database_id")
else:
    print("WARNING: staging database_id placeholder not matched; check wrangler.jsonc manually")
' "$D1_ID"

echo "All staging resources verified."
