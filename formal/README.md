# Formal Verification Model (TLA+)

## What `FailoverCheck.tla` Proves
Under the modeled abstractions (`Nodes = {"pgA", "pgB"}`, synchronous lease state transitions, and self-fencing on DCS isolation), TLC exhaustively checks that:
1. **`AtMostOnePrimary`**: At no reachable state are two nodes independently writable primaries simultaneously.
2. **`LeaderMatchesWritable`**: Any writable node holds the active `leaseHolder` token and `primary` role.

## What It Does NOT Prove
- It does **not** prove the absence of bugs in PostgreSQL C code, Python Patroni, or Go `pgxpool`.
- It does **not** model asynchronous WAL lag or acknowledged-write RPO loss during ungraceful crashes.
- It does **not** prove OS kernel signal delivery or network packet-level behavior; those are verified empirically via the Docker integration suite.
