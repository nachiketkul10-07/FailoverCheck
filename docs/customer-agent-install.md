# Customer Linux Agent Installation & Permissions Guide (`fc-agent`)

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

## 2. Least-Privilege PostgreSQL Permissions
`fc-agent` never needs PostgreSQL superuser (`postgres`) or write access to your application's business tables:
- **For FC-06 (Read-Only Diagnostics):** A role with `CONNECT` + `pg_monitor` (or `SELECT` on `pg_stat_replication` and `pg_is_in_recovery()`).
- **For FC-05 (Isolated Workload & Idempotency):** `CREATE` on the database (or pre-created `failovercheck_lab` schema owned by the agent role) with `SELECT, INSERT, DELETE` restricted solely to `failovercheck_lab.fc_workload_ops`.

## 3. Configure Database Targets & Polling
Edit `/etc/failovercheck/agent.json` (owned by `failovercheck:failovercheck`, mode `0600`). Default polling is `poll_interval_sec: 30` (combined `/api/agent/poll`) and `discovery_interval_sec: 300` (hash-deduplicated).

Verify discovery locally:
```bash
sudo -u failovercheck /usr/local/bin/fc-agent discover --config /etc/failovercheck/agent.json
```

## 4. Start Service & Uninstall
```bash
sudo systemctl start fc-agent
sudo journalctl -u fc-agent -f
# To uninstall:
sudo ./packaging/systemd/uninstall.sh
```
