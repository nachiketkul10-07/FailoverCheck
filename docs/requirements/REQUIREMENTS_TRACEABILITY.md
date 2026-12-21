# Requirements traceability

| Requirement area | Source | Frontend | Backend | API | Entity | Test | State |
|---|---|---|---|---|---|---|---|
| Product, public demo, honest evidence | 01 PRD | Landing, dashboard | status/runner | `/api/v1/status` | Cluster, Run | API status and evidence integration | Partial; honest blocked response only |
| Resource feasibility and topology | 02 TRD | System, topology | cluster supervisor | `/api/v1/cluster/topology` | Node, Cluster | Compose replication/failover tests | Not implemented |
| User journeys and run states | 03 Flow | Playground, live run, report | run state machine | `/api/v1/runs*` | Run, Event | lifecycle/cancel tests | Not implemented |
| Responsive visual language/accessibility | 04 UI/UX | shared shell/pages | — | status/scenarios/metrics | — | build, Playwright, axe | In progress |
| Persistence and domain model | 05 Schema | history/reports | repository/model | runs/reports | Run, Event, Measurement | model/API tests | Not implemented |
| Delivery sequence and acceptance | 06 Plan | all pages | all modules | full contract | all | CI/integration | In progress |

## Contradictions and resolution

- The prompt names Go 1.22 in the existing scaffold but asks for current Go. Use a pinned supported toolchain in CI and update Docker consistently after checking availability; do not label a version current without verification.
- Required Render Free 512 MB budget conflicts with running two PostgreSQL processes, etcd, two Python Patroni agents, proxies, and API. Do not deploy until measured peak usage passes the stated headroom gate.
- Public no-login destructive tests conflict with abuse risk. A fixed scenario allowlist, global lock, cooldown, rate limits, and truthful readiness gate are mandatory; CORS is not authorization.
- Render filesystem is ephemeral while run history is requested. Server history is bounded/in-memory and must be labeled volatile; downloadable/browser-local reports are separate.
- Single etcd member and co-located DB processes cannot provide infrastructure failure-domain HA. Product disclosure must state this limitation.
