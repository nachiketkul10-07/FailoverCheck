import React from 'react';
import { motion } from 'framer-motion';
import { Database, GitMerge, ShieldAlert, Server, Waypoints } from 'lucide-react';
import type { ClusterTopology, ComponentHealth } from '../api/types';

function stateColor(c?: ComponentHealth): string {
  if (!c) return 'unknown';
  if (c.status === 'healthy') return c.role === 'primary' ? 'primary' : 'healthy';
  if (c.status === 'degraded') return 'degraded';
  if (c.status === 'down') return 'down';
  return 'unknown';
}

export function TopologyDiagram({ topology }: { topology?: ClusterTopology }) {
  const pgA = topology?.postgres_a;
  const pgB = topology?.postgres_b;
  const repl = topology?.replication;

  return (
    <div className="topo-wrap" role="region" aria-label="Live cluster topology">
      <div className="topo-row">
        <TopoNode
          icon={<Waypoints size={17} />}
          name="Toxiproxy"
          detail={topology?.toxiproxy.detail || 'Endpoint :15432'}
          state={stateColor(topology?.toxiproxy)}
        />
        <div className="topo-line active" />
        <TopoNode
          icon={<GitMerge size={17} />}
          name="HAProxy"
          detail={topology?.haproxy.detail || 'Router :6432'}
          state={stateColor(topology?.haproxy)}
        />
        <div className="topo-split">
          <div
            className={`topo-branch ${
              pgA?.role === 'primary' && pgA?.status === 'healthy' ? 'routed' : ''
            }`}
          />
          <div
            className={`topo-branch ${
              pgB?.role === 'primary' && pgB?.status === 'healthy' ? 'routed' : ''
            }`}
          />
        </div>
        <div className="topo-nodes-col">
          <TopoNode
            icon={<Database size={17} />}
            name="PostgreSQL A"
            detail={
              pgA
                ? `${pgA.role?.toUpperCase() || 'UNKNOWN'} · ${pgA.status} · TL ${pgA.timeline ?? '—'}`
                : 'Unknown'
            }
            state={stateColor(pgA)}
            badge={pgA?.role === 'primary' ? 'PRIMARY' : pgA?.role === 'replica' ? 'REPLICA' : undefined}
          />
          <div className="topo-wal">
            <span className={repl?.healthy ? 'wal-pill ok' : 'wal-pill'}>
              {repl?.healthy
                ? `WAL ${repl.state} · LSN ${repl.sent_lsn || '—'} · lag ${repl.lag_bytes} B`
                : `Replication: ${repl?.state || 'unknown'}`}
            </span>
          </div>
          <TopoNode
            icon={<Database size={17} />}
            name="PostgreSQL B"
            detail={
              pgB
                ? `${pgB.role?.toUpperCase() || 'UNKNOWN'} · ${pgB.status} · TL ${pgB.timeline ?? '—'}`
                : 'Unknown'
            }
            state={stateColor(pgB)}
            badge={pgB?.role === 'primary' ? 'PRIMARY' : pgB?.role === 'replica' ? 'REPLICA' : undefined}
          />
        </div>
      </div>

      <div className="topo-dcs-bar">
        <TopoNode
          icon={<Server size={15} />}
          name="etcd DCS"
          detail={topology?.etcd.detail || 'Single-member :2379'}
          state={stateColor(topology?.etcd)}
          compact
        />
        <TopoNode
          icon={<ShieldAlert size={15} />}
          name="Patroni A"
          detail={topology?.patroni_a.detail || 'Agent :8008'}
          state={stateColor(topology?.patroni_a)}
          compact
        />
        <TopoNode
          icon={<ShieldAlert size={15} />}
          name="Patroni B"
          detail={topology?.patroni_b.detail || 'Agent :8009'}
          state={stateColor(topology?.patroni_b)}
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
      transition={{ duration: 0.22 }}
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
