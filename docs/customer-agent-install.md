# Customer Linux Agent Installation Guide (`fc-agent`)

## Prerequisites
- Linux `x86_64` or `arm64` host with network access to your PostgreSQL cluster and outbound HTTPS (`443`) to your FailoverCheck Cloudflare Worker.
- No Docker required.

## 1. Install
Download the release binary and SHA-256 checksum from GitHub Releases, then run:
```bash
sudo ./packaging/systemd/install.sh \
  --binary ./fc-agent-linux-amd64 \
  --sha256 <EXPECTED_SHA256> \
  --cloud https://failovercheck-api-staging.<your-subdomain>.workers.dev \
  --code fce_<YOUR_ENROLLMENT_CODE>
```

## 2. Configure Database Targets
Edit `/etc/failovercheck/agent.json` (owned by `failovercheck:failovercheck`, mode `0600`) with your local PostgreSQL writer/reader DSNs and optional Patroni/etcd/HAProxy/Toxiproxy endpoints.

Verify discovery locally:
```bash
sudo -u failovercheck /usr/local/bin/fc-agent discover --config /etc/failovercheck/agent.json
```

## 3. Start Service
```bash
sudo systemctl start fc-agent
sudo journalctl -u fc-agent -f
```

## 4. Uninstall
```bash
sudo ./packaging/systemd/uninstall.sh
```
