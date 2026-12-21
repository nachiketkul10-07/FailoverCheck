import React from 'react';
import { motion } from 'framer-motion';
import type { SystemStatus } from '../api/types';
import { TopologyDiagram } from '../components/TopologyDiagram';

export function TopologyPage({ status }: { status?: SystemStatus }) {
  const topo = status?.topology;
  const rows = topo
    ? [
        topo.etcd,
        topo.patroni_a,
        topo.postgres_a,
        topo.patroni_b,
        topo.postgres_b,
        topo.haproxy,
        topo.toxiproxy,
      ]
    : [];

  return (
    <motion.div
      className="content"
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.18 }}
    >
      <div className="title">
        <div>
          <div className="eyebrow">CLUSTER ARCHITECTURE</div>
          <h1>Live topology &amp; replication</h1>
          <p>Real-time process health, Patroni roles, HAProxy routing, and WAL streaming LSNs.</p>
        </div>
      </div>

      <section className="panel">
        <div className="panelhead">
          <h2>Interactive data-path diagram</h2>
          <span>SAMPLED {topo?.sampled_at ? new Date(topo.sampled_at).toLocaleTimeString() : '—'}</span>
        </div>
        <TopologyDiagram topology={topo} />
      </section>

      <section className="panel">
        <div className="panelhead">
          <h2>Component inventory</h2>
          <span>LOOPBACK-ONLY INTERNAL PORTS</span>
        </div>
        <div className="table-scroll">
          <table className="data-table">
            <thead>
              <tr>
                <th>Component</th>
                <th>Status</th>
                <th>Role</th>
                <th>Internal port</th>
                <th>Timeline</th>
                <th>Detail</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((c) => (
                <tr key={c.name}>
                  <td>
                    <strong>{c.name}</strong>
                  </td>
                  <td>
                    <span className={`state-tag ${c.status}`}>{c.status}</span>
                  </td>
                  <td className="mono">{c.role || '—'}</td>
                  <td className="mono">{c.port ? `127.0.0.1:${c.port}` : '—'}</td>
                  <td className="mono">{c.timeline ?? '—'}</td>
                  <td>{c.detail || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </motion.div>
  );
}
