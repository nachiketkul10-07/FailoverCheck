import React from 'react';
import { motion } from 'framer-motion';
import { ArrowRight, Database, GitMerge, Server, ShieldAlert, Waypoints } from 'lucide-react';
import type { ClusterTopology, ComponentHealth } from '../api/types';

function stateClass(c?: ComponentHealth): string {
  if (!c) return 'is-unknown';
  if (c.status === 'healthy') return c.role === 'primary' ? 'is-primary' : 'is-healthy';
  if (c.status === 'degraded') return 'is-degraded';
  if (c.status === 'down') return 'is-down';
  return 'is-unknown';
}

export function TopologyDiagram({ topology }: { topology?: ClusterTopology }) {
  const pgA = topology?.postgres_a;
  const pgB = topology?.postgres_b;
  const repl = topology?.replication;

  return (
    <div className="topo-wrap" role="region" aria-label="Live cluster topology">
      {/* Tier 1: Application Entry & Primary Router */}
      <div className="topo-tier-label">APPLICATION DATA PATH</div>
      <div className="topo-routing-row">
        <TopoNode
          icon={<Waypoints size={17} />}
          name="Toxiproxy"
          detail={topology?.toxiproxy.detail || 'Endpoint :15432'}
          state={stateClass(topology?.toxiproxy)}
        />
        <div className="topo-arrow" aria-hidden="true">
          <span className="topo-arrow-line" />
          <ArrowRight size={14} />
        </div>
        <TopoNode
          icon={<GitMerge size={17} />}
          name="HAProxy"
          detail={topology?.haproxy.detail || 'Router :6432'}
          state={stateClass(topology?.haproxy)}
        />
      </div>

      {/* Tier 2: PostgreSQL Primary & Streaming Replica */}
      <div className="topo-tier-label" style={{ marginTop: 14 }}>
        POSTGRESQL 15 NODES &amp; WAL STREAMING
      </div>
      <div className="topo-db-grid">
        <TopoNode
          icon={<Database size={17} />}
          name="PostgreSQL A"
          detail={
            pgA
              ? `:5432 · ${pgA.status} · TL ${pgA.timeline ?? '—'}`
              : 'Unknown'
          }
          state={stateClass(pgA)}
          badge={pgA?.role === 'primary' ? 'PRIMARY' : pgA?.role === 'replica' ? 'REPLICA' : undefined}
        />

        <div className="topo-wal">
          <span className={repl?.healthy ? 'wal-pill ok' : 'wal-pill'}>
            {repl?.healthy
              ? `WAL ${repl.state} · ${repl.sent_lsn || '—'} · ${repl.lag_bytes} B lag`
              : `Replication: ${repl?.state || 'unknown'}`}
          </span>
        </div>

        <TopoNode
          icon={<Database size={17} />}
          name="PostgreSQL B"
          detail={
            pgB
              ? `:5433 · ${pgB.status} · TL ${pgB.timeline ?? '—'}`
              : 'Unknown'
          }
          state={stateClass(pgB)}
          badge={pgB?.role === 'primary' ? 'PRIMARY' : pgB?.role === 'replica' ? 'REPLICA' : undefined}
        />
      </div>

      {/* Tier 3: Coordination & Patroni Agents */}
      <div className="topo-tier-label" style={{ marginTop: 14 }}>
        COORDINATION &amp; CONSENSUS
      </div>
      <div className="topo-dcs-bar">
        <TopoNode
          icon={<Server size={15} />}
          name="etcd DCS"
          detail={topology?.etcd.detail || 'Single-member :2379'}
          state={stateClass(topology?.etcd)}
          compact
        />
        <TopoNode
          icon={<ShieldAlert size={15} />}
          name="Patroni A"
          detail={topology?.patroni_a.detail || 'Agent :8008'}
          state={stateClass(topology?.patroni_a)}
          badge={topology?.patroni_a.role === 'primary' ? 'LEADER' : undefined}
          compact
        />
        <TopoNode
          icon={<ShieldAlert size={15} />}
          name="Patroni B"
          detail={topology?.patroni_b.detail || 'Agent :8009'}
          state={stateClass(topology?.patroni_b)}
          badge={topology?.patroni_b.role === 'primary' ? 'LEADER' : undefined}
          compact
        />
      </div>
    </div>
  );
}

function TopoNode({
  icon,
  name,
  detail,
  state,
  badge,
  compact,
}: {
  icon: React.ReactNode;
  name: string;
  detail: string;
  state: string;
  badge?: string;
  compact?: boolean;
}) {
  return (
    <motion.div
      layout
      transition={{ duration: 0.2 }}
      className={`topo-node ${state} ${compact ? 'compact' : ''}`}
    >
      <div className={`nodeicon ${state}`}>
        {icon}
        <span />
      </div>
      <div className="topo-node-text">
        <div className="topo-node-title">
          <b>{name}</b>
          {badge && <span className={`role-chip ${state}`}>{badge}</span>}
        </div>
        <small>{detail}</small>
      </div>
    </motion.div>
  );
}
