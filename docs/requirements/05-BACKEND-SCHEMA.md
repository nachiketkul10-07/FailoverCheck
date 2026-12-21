FAILOVERCHECK

Backend Schema and Data Model

Run records, event envelopes, metrics, topology snapshots, workload evidence and retention model

Document purpose

Run records, event envelopes, metrics, topology snapshots, workload evidence and retention model. This document is one part of the six-document FailoverCheck baseline. The six documents are intended to be read together and maintained as a coordinated specification.

Document control

Contents

1. Data design principles

2. Logical entity relationship overview

3. In-memory control-plane model

4. Workload database schema

5. API resource mapping and payloads

6. Constraints, indexes and retention

7. Event and metric dictionaries

8. Migration, reset and seed strategy

1. Data design principles

The test cluster is the system under test, not a permanent application datastore.

No external persistent database is included in the zero-cost hosting baseline.

Run orchestration records are held in a bounded in-memory store for the current backend boot.

Each server boot receives a new boot_id; run IDs from a prior boot are not treated as retrievable server records.

The visitor may explicitly save exported reports in their own browser IndexedDB.

Synthetic workload operations are stored in the disposable PostgreSQL test schema and replicated through WAL.

All timestamps are UTC RFC 3339; monotonic clocks are used for duration calculation.

Use UUIDs for run, event, node, operation and report identifiers.

Do not store secrets, full visitor IP addresses or arbitrary visitor-provided SQL.

2. Logical entity relationship overview

Figure 1. Logical run/evidence model. Run events, metrics, cluster snapshots, workload outcomes and reports are linked by run_id.

3. In-memory control-plane model

3.1 TestRun

3.2 RunEvent

3.3 MetricSample

3.4 ClusterSnapshot

4. Workload database schema

The disposable PostgreSQL cluster contains a small schema used to verify read/write behavior and replicated operation outcomes. It is initialized on every fresh cluster bootstrap. This database is not used as the durable run-history store.

The workload payload is synthetic and deterministic. Use unique operation_id and uniqueness constraints to test duplicate prevention. Keep test rows bounded and truncate only during a confirmed safe reset, never during an active run.

4.1 Transaction outcome vocabulary

5. API resource mapping and payloads

5.1 Example run response

6. Constraints, indexes and retention

In-memory maps are bounded by maximum retained runs, events/run, metric samples/run and total memory budget.

Every run/event lookup verifies boot_id to prevent stale cross-restart retrieval.

RunEvent sequence is monotonically increasing per run; duplicates are rejected.

Scenario IDs and option bounds are server-owned, not client-defined.

All times are UTC; durations use monotonic clocks to avoid wall-clock adjustments.

Report files have maximum size and no embedded secrets/internal addresses.

IndexedDB schema is versioned and stores only visitor-selected report exports and metadata.

Clear browser-local records through an explicit UI action.

7. Event and metric dictionaries

8. Migration, reset and seed strategy

Run the workload schema migration as part of fresh cluster bootstrap after database role verification.

Use a versioned SQL migration directory; migration is idempotent where feasible and verifies schema version.

Seed only a small deterministic dataset clearly marked synthetic.

Reset sequence: stop accepting runs → confirm no active worker → restore topology/rejoin replica → verify streaming → truncate run-scoped workload test rows → re-run smoke test → unlock public test capacity.

If cluster state cannot be safely restored, remain degraded and block new runs.

No migration should imply persistent server-side run history; only the disposable workload schema is inside PostgreSQL.
