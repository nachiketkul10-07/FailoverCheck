# Operations Runbook

## Cold Start Behavior (Render Free)
- Render Free spins down after 15 minutes without inbound requests.
- On next visit, `/health/live` responds as soon as the Go process binds `0.0.0.0:$PORT`, while `/api/v1/status` reports `state: "initializing"` until `etcd`, `patroni-a`, `patroni-b`, `haproxy`, `toxiproxy`, and `pgxpool` pass real checks (~15-30s after container wake).

## Degraded Cluster Recovery
- If a test fails mid-way and leaves the cluster `degraded`, trigger `POST /api/v1/system/recover` (or click **Recover cluster** in the Playground) to re-run bootstrap verification.
- On container restart, a new `boot_id` is generated and all ephemeral cluster state is rebuilt cleanly.
