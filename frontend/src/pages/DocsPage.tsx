import React from 'react';
import { motion } from 'framer-motion';

const SECTIONS = [
  {
    title: 'Architecture & Single-Host Boundary',
    body: 'FailoverCheck runs two independent PostgreSQL 15 processes (pg-a on :5432, pg-b on :5433), two Patroni 3.0.2 agents (:8008, :8009), one etcd v3.5.17 DCS (:2379), HAProxy (:6432), Toxiproxy (:15432), and the Go API inside a single 512 MB Render Free Docker container supervised by s6. Because all processes share one container and one etcd member, this laboratory proves real process failover and WAL replication—not multi-AZ or VM disaster recovery.',
  },
  {
    title: 'Unexpected Primary Failure & Patroni Promotion (FC-01)',
    body: 'When FC-01 runs, the Go orchestrator suppresses s6 auto-restart on the active primary Patroni service (s6-svc -o) and sends SIGKILL to the primary Patroni + PostgreSQL process group. Because the primary does not gracefully release its etcd leader lock, the surviving Patroni agent waits for the 10-second TTL lease to expire, wins election, promotes the streaming replica, and updates /primary HTTP health. HAProxy detects the new primary via HTTP health check and routes pgxpool traffic to it. Afterward, the old primary rejoins safely via Patroni rewind/reinit.',
  },
  {
    title: 'Planned Switchover vs Crash (FC-02)',
    body: 'Planned switchover invokes Patroni’s /switchover REST endpoint for a graceful handoff with minimal disruption, whereas FC-01 tests ungraceful process termination and lease expiry.',
  },
  {
    title: 'HAProxy, Toxiproxy & pgxpool Recovery (FC-03, FC-04)',
    body: 'The Go application connects exclusively to 127.0.0.1:15432 (Toxiproxy) -> 127.0.0.1:6432 (HAProxy) -> active primary. Toxiproxy injects real TCP disconnects and downstream latency toxics so you can observe pgxpool connection eviction, retry behavior, and P50/P95/P99 latency impact.',
  },
  {
    title: 'Transaction Uncertainty & Duplicate Detection (FC-05)',
    body: 'A client timeout during failover does not prove a transaction rolled back—it may have committed on the primary before the crash or connection drop. FailoverCheck tags every write with a unique UUID operation_id (PRIMARY KEY), reconciles uncertain writes against the recovered primary, and verifies PostgreSQL error 23505 (unique_violation) blocks duplicate replays.',
  },
  {
    title: 'Security & Abuse Controls',
    body: 'No login is required, so the public API enforces a strict scenario allowlist, bounded concurrency/duration, global single-run mutex, post-run cooldown, per-IP token-bucket rate limiting (using hashed client IPs), strict CORS origin allowlist, 16 KB body limit, and zero arbitrary SQL or shell execution.',
  },
];

export function DocsPage() {
  return (
    <motion.div
      className="content"
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.18 }}
    >
      <div className="title">
        <div>
          <div className="eyebrow">METHODOLOGY &amp; REFERENCE</div>
          <h1>Documentation</h1>
          <p>How FailoverCheck executes real Patroni failovers, measures recovery, and enforces safety.</p>
        </div>
      </div>

      <div className="docs-stack">
        {SECTIONS.map((s) => (
          <section className="panel" key={s.title} style={{ padding: 20 }}>
            <h2 style={{ marginTop: 0, fontSize: 16 }}>{s.title}</h2>
            <p style={{ marginBottom: 0, fontSize: 13, lineHeight: 1.7, color: 'var(--muted)' }}>
              {s.body}
            </p>
          </section>
        ))}
      </div>
    </motion.div>
  );
}
