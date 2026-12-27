#!/usr/bin/env bash
set -euo pipefail

# FailoverCheck Native Linux Agent Installer (no Docker required)
# Usage:
#   sudo ./install.sh --binary ./fc-agent-linux-amd64 --sha256 <expected_sha256> \
#     --cloud https://failovercheck-api-staging.<subdomain>.workers.dev \
#     --code fce_...

BINARY_PATH=""
EXPECTED_SHA256=""
CLOUD_URL=""
ENROLL_CODE=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --binary) BINARY_PATH="$2"; shift 2 ;;
    --sha256) EXPECTED_SHA256="$2"; shift 2 ;;
    --cloud) CLOUD_URL="$2"; shift 2 ;;
    --code) ENROLL_CODE="$2"; shift 2 ;;
    *) echo "Unknown arg: $1" >&2; exit 2 ;;
  esac
done

if [[ -z "$BINARY_PATH" || ! -f "$BINARY_PATH" ]]; then
  echo "Error: --binary path to fc-agent executable is required" >&2
  exit 1
fi

if [[ -n "$EXPECTED_SHA256" ]]; then
  ACTUAL_SHA256="$(sha256sum "$BINARY_PATH" | awk '{print $1}')"
  if [[ "$ACTUAL_SHA256" != "$EXPECTED_SHA256" ]]; then
    echo "Checksum mismatch! expected=$EXPECTED_SHA256 actual=$ACTUAL_SHA256" >&2
    exit 1
  fi
  echo "SHA-256 checksum verified."
fi

if ! id -u failovercheck >/dev/null 2>&1; then
  useradd --system --no-create-home --shell /usr/sbin/nologin failovercheck
fi

install -d -o failovercheck -g failovercheck -m 0750 /etc/failovercheck /var/lib/failovercheck
install -m 0755 "$BINARY_PATH" /usr/local/bin/fc-agent

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
if [[ ! -f /etc/failovercheck/agent.json ]]; then
  install -o failovercheck -g failovercheck -m 0600 "$SCRIPT_DIR/agent.example.json" /etc/failovercheck/agent.json
fi

if [[ -n "$CLOUD_URL" && -n "$ENROLL_CODE" ]]; then
  sudo -u failovercheck /usr/local/bin/fc-agent enroll \
    --config /etc/failovercheck/agent.json \
    --cloud "$CLOUD_URL" \
    --code "$ENROLL_CODE"
fi

install -m 0644 "$SCRIPT_DIR/fc-agent.service" /etc/systemd/system/fc-agent.service
systemctl daemon-reload
systemctl enable fc-agent.service
echo "Installed fc-agent. Configure target DSNs in /etc/failovercheck/agent.json and run: sudo systemctl start fc-agent"
