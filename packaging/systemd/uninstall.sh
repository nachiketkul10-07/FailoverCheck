#!/usr/bin/env bash
set -euo pipefail

systemctl stop fc-agent.service || true
systemctl disable fc-agent.service || true
rm -f /etc/systemd/system/fc-agent.service
systemctl daemon-reload
rm -f /usr/local/bin/fc-agent
echo "Stopped and removed fc-agent binary and systemd unit."
echo "Config and state preserved at /etc/failovercheck and /var/lib/failovercheck (remove manually if desired)."
