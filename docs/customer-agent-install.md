# Customer Linux Agent Installation Guide (`fc-agent`)

## Prerequisites
- Linux `x86_64` or `arm64` host with network access to your PostgreSQL cluster and outbound HTTPS (`443`) to your FailoverCheck Pages origin (`/api/agent/*` is proxied to the Worker).
- No Docker required.

## 1. Install
Download the release binary and `SHA256SUMS.txt` from GitHub Actions/Releases, then run:
```bash
sudo ./packaging/systemd/install.sh \
  --binary ./fc-agent-linux-amd64 \
  --sha256 <EXPECTED_SHA256> \
  --cloud https://failovercheck-team-staging.pages.dev \
  --code fce_<YOUR_ENROLLMENT_CODE>
```

## 2. Configure Database Targets & Polling
Edit `/etc/failovercheck/agent.json` (owned by `failovercheck:failovercheck`, mode `0600`) with your local PostgreSQL DSNs. Default polling is `poll_interval_sec: 15` (combined `/api/agent/poll`) and `discovery_interval_sec: 300` (hash-deduplicated).

Verify discovery locally:
```bash
sudo -u failovercheck /usr/local/bin/fc-agent discover --config /etc/failovercheck/agent.json
```

## 3. Start Service & Uninstall
```bash
sudo systemctl start fc-agent
sudo journalctl -u fc-agent -f
# To uninstall:
sudo ./packaging/systemd/uninstall.sh
```
