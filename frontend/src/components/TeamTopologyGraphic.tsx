import React from 'react';
import { Activity, Database, GitBranch, Network, Server, ShieldCheck } from 'lucide-react';
import type { CloudEnvironment } from '../api/cloudTypes';

interface DiscoveredCaps {
  postgres_connected?: boolean;
  has_replica?: boolean;
  has_patroni?: boolean;
  has_etcd?: boolean;
  has_haproxy?: boolean;
  has_toxiproxy?: boolean;
  has_failover_adapter?: boolean;
  has_dcs_isolation_adapter?: boolean;
}

interface DiscoveredTopo {
  pg_topology_type?: string;
  writer?: { reachable?: boolean; role?: string; server_port?: number };
  reader?: { reachable?: boolean; role?: string; server_port?: number };
  reader_read_only?: boolean;
  replication?: { streaming_replicas?: number; state?: string; replay_lag_bytes?: number };
}

function parseSafe<T>(raw: string | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function TeamTopologyGraphic({ env }: { env?: CloudEnvironment }) {
  if (!env) {
    return (
      <div className="topo-wrap">
        <div className="notice">
          <div>
            <b>No environment selected</b>
            <p>Register a PostgreSQL environment in Environments to inspect its live topology.</p>
          </div>
        </div>
      </div>
    );
  }

  const caps = parseSafe<DiscoveredCaps>(env.capabilities_json, {});
  const topo = parseSafe<DiscoveredTopo>(env.discovered_topology_json, {});
  const pgUp = Boolean(caps.postgres_connected);
  const replicas = topo.replication?.streaming_replicas ?? 0;

  return (
    <div className="topo-wrap">
      <div className="topo-tier-label">CONTROL &amp; ROUTING PATH</div>
      <div className="topo-routing-row">
        <div className={`topo-node ${pgUp ? 'is-healthy' : 'is-degraded'}`}>
          <div className={`nodeicon ${pgUp ? 'is-healthy' : 'is-degraded'}`}>
            <Server size={16} />
            <span />
          </div>
          <div className="topo-node-text">
            <div className="topo-node-title">
              <b>fc-agent</b>
              <span className="role-chip">OUTBOUND HTTPS</span>
            </div>
            <small>{pgUp ? 'Connected to target host' : 'Waiting for PG probe'}</small>
          </div>
        </div>

        <svg className="flow-svg" width="64" height="24" viewBox="0 0 64 24" aria-hidden="true">
          <line
            x1="4"
            y1="12"
            x2="54"
            y2="12"
            stroke={pgUp ? '#22c55e' : '#facc15'}
            strokeWidth="2"
            strokeDasharray="5 4"
          />
          <polygon points="52,7 62,12 52,17" fill={pgUp ? '#22c55e' : '#facc15'} />
        </svg>

        <div className={`topo-node ${caps.has_haproxy || caps.has_toxiproxy ? 'is-healthy' : ''}`}>
          <div className={`nodeicon ${caps.has_haproxy || caps.has_toxiproxy ? 'is-healthy' : ''}`}>
            <Network size={16} />
            <span />
          </div>
          <div className="topo-node-text">
            <div className="topo-node-title">
              <b>Proxy &amp; Fault Layer</b>
              <span className="role-chip">{caps.has_haproxy ? 'HAPROXY' : 'DIRECT'}</span>
            </div>
            <small>
              HAProxy: {caps.has_haproxy ? 'Active' : 'Direct DSN'} · Toxiproxy: {caps.has_toxiproxy ? 'Active' : 'Off'}
            </small>
          </div>
        </div>
      </div>

      <div className="topo-tier-label" style={{ marginTop: 16 }}>
        POSTGRESQL DATA LAYER ({env.env_class.toUpperCase()})
      </div>
      <div className="topo-db-grid">
        <div className={`topo-node ${pgUp ? 'is-primary' : 'is-down'}`}>
          <div className={`nodeicon ${pgUp ? 'is-primary' : 'is-down'}`}>
            <Database size={16} />
            <span />
          </div>
          <div className="topo-node-text">
            <div className="topo-node-title">
              <b>PostgreSQL Writer</b>
              <span className="role-chip is-primary">{(topo.writer?.role || 'primary').toUpperCase()}</span>
            </div>
            <small>{pgUp ? `Reachable · port ${topo.writer?.server_port || 5432} · lab: failovercheck_lab` : 'Unreachable'}</small>
          </div>
        </div>

        <div className="topo-wal">
          <span className={`wal-pill ${caps.has_replica ? 'ok' : ''}`}>
            <GitBranch size={11} style={{ marginRight: 5, verticalAlign: 'middle' }} />
            {caps.has_replica
              ? `${replicas} streaming replica · lag ${topo.replication?.replay_lag_bytes ?? 0} B`
              : 'Single-node endpoint (0 replicas)'}
          </span>
        </div>

        <div className={`topo-node ${caps.has_replica ? 'is-healthy' : ''}`}>
          <div className={`nodeicon ${caps.has_replica ? 'is-healthy' : ''}`}>
            <Database size={16} />
            <span />
          </div>
          <div className="topo-node-text">
            <div className="topo-node-title">
              <b>Standby / Reader</b>
              <span className="role-chip">{caps.has_replica ? 'REPLICA' : 'NONE'}</span>
            </div>
            <small>
              {caps.has_replica
                ? `Reader RO: ${topo.reader_read_only ? 'Verified' : 'Streaming'}`
                : 'Add replica + Patroni to unlock FC-02'}
            </small>
          </div>
        </div>
      </div>

      <div className="topo-tier-label" style={{ marginTop: 16 }}>
        ORCHESTRATION &amp; ADAPTERS
      </div>
      <div className="topo-dcs-bar">
        <div className={`topo-node compact ${caps.has_patroni ? 'is-healthy' : ''}`}>
          <ShieldCheck size={15} />
          <div className="topo-node-text">
            <b>Patroni HA</b>
            <small>{caps.has_patroni ? 'REST API reachable' : 'Not configured'}</small>
          </div>
        </div>
        <div className={`topo-node compact ${caps.has_etcd ? 'is-healthy' : ''}`}>
          <Activity size={15} />
          <div className="topo-node-text">
            <b>etcd DCS</b>
            <small>{caps.has_etcd ? 'Healthy quorum' : 'Not configured'}</small>
          </div>
        </div>
        <div className={`topo-node compact ${caps.has_failover_adapter || caps.has_dcs_isolation_adapter ? 'is-healthy' : ''}`}>
          <Server size={15} />
          <div className="topo-node-text">
            <b>Fault Adapters</b>
            <small>
              Systemd: {caps.has_failover_adapter ? '✓' : '✗'} · DCS Proxy: {caps.has_dcs_isolation_adapter ? '✓' : '✗'}
            </small>
          </div>
        </div>
      </div>
    </div>
  );
}
