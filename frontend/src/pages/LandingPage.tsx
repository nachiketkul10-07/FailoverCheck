import React from 'react';
import { Link } from 'react-router-dom';
import { motion } from 'framer-motion';
import {
  Activity,
  ArrowRight,
  BookOpen,
  CheckCircle2,
  Database,
  FlaskConical,
  GitBranch,
  Layers,
  Shield,
} from 'lucide-react';
import type { SystemStatus } from '../api/types';

export function LandingPage({
  status,
  isError,
  isLoading,
}: {
  status?: SystemStatus;
  isError: boolean;
  isLoading: boolean;
}) {
  return (
    <motion.div
      className="content"
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.18 }}
    >
      <section className="hero">
        <div className="eyebrow">POSTGRESQL HIGH-AVAILABILITY RESILIENCE LABORATORY</div>
        <h1>Verify real Patroni failover, routing, and client recovery.</h1>
        <p className="hero-sub">
          FailoverCheck runs a real two-node PostgreSQL 15 cluster managed by Patroni and etcd,
          routed through HAProxy and Toxiproxy, inside a live remote container. Trigger a controlled
          primary crash from your browser and inspect measured recovery evidence—no local setup or
          login required.
        </p>

        <div className="hero-actions">
          <Link className="primary" to="/playground">
            <FlaskConical size={15} /> Open Failover Playground
          </Link>
          <Link className="btn-secondary" to="/dashboard">
            <Activity size={15} /> Live Control Room
          </Link>
          <Link className="btn-secondary" to="/docs">
            <BookOpen size={15} /> Read Methodology
          </Link>
        </div>

        <div className="hero-status-bar">
          <span className={`badge-pill ${isError ? 'red' : status?.ready ? 'green' : 'amber'}`}>
            {isError
              ? 'Backend waking or offline (Render Free cold start ~60s)'
              : isLoading
              ? 'Checking backend readiness...'
              : status?.ready
              ? `Cluster READY · Primary ${
                  status.topology.postgres_a.role === 'primary' ? 'pg-a' : 'pg-b'
                } · Streaming replica verified`
              : `Cluster ${status?.state || 'initializing'}: ${status?.reason || ''}`}
          </span>
        </div>
      </section>

      <div className="grid-3">
        <div className="feature-card">
          <Database size={18} className="accent-icon" />
          <h3>Real WAL &amp; Patroni Election</h3>
          <p>
            Two independent PostgreSQL 15 processes with streaming WAL replication, etcd3 DCS, and
            Patroni leader leases. No browser mocks or simulated roles.
          </p>
        </div>
        <div className="feature-card">
          <Layers size={18} className="accent-icon" />
          <h3>HAProxy + Toxiproxy Path</h3>
          <p>
            Application traffic flows through Toxiproxy (:15432) and HAProxy (:6432) using pgxpool,
            testing real stale-connection recovery and uncertain commits.
          </p>
        </div>
        <div className="feature-card">
          <CheckCircle2 size={18} className="accent-icon" />
          <h3>Evidence-Backed Reports</h3>
          <p>
            Every run records LSN positions, election timing, first verified write recovery, P50/P95/P99
            latency, and exports JSON, HTML, and JUnit XML.
          </p>
        </div>
      </div>

      <section className="panel">
        <div className="panelhead">
          <h2>Architecture &amp; Free-Tier Boundaries</h2>
          <span>TRANSPARENT DISCLOSURE</span>
        </div>
        <div className="doc-list">
          <div className="checkrow">
            <span>
              <Shield size={14} style={{ marginRight: 8, verticalAlign: 'middle' }} />
              <strong>Single-host laboratory</strong>
            </span>
            <small>
              PostgreSQL A, PostgreSQL B, and a single etcd member run in one container; does not model
              multi-AZ or VM failure domains.
            </small>
          </div>
          <div className="checkrow">
            <span>
              <Activity size={14} style={{ marginRight: 8, verticalAlign: 'middle' }} />
              <strong>Render Free cold starts &amp; ephemeral boot</strong>
            </span>
            <small>
              Backend sleeps after 15 min idle (~60s wake-up) and rebuilds a fresh cluster on restart;
              save reports locally in IndexedDB or download them.
            </small>
          </div>
          <div className="checkrow">
            <span>
              <GitBranch size={14} style={{ marginRight: 8, verticalAlign: 'middle' }} />
              <strong>Public CI &amp; zero-cost hosting</strong>
            </span>
            <small>
              Hosted strictly on $0 free tiers with no payment card.{' '}
              <Link to="/docs" style={{ color: 'var(--mint)' }}>
                Read full architecture <ArrowRight size={12} style={{ verticalAlign: 'middle' }} />
              </Link>
            </small>
          </div>
        </div>
      </section>
    </motion.div>
  );
}
