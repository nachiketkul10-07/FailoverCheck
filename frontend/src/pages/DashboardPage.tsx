import React from 'react';
import { Link } from 'react-router-dom';
import { motion } from 'framer-motion';
import {
  Activity,
  ArrowUpRight,
  FlaskConical,
  Play,
  RefreshCw,
  Shield,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { MetricsSummary, SystemStatus } from '../api/types';
import { TopologyDiagram } from '../components/TopologyDiagram';

interface DashboardPageProps {
  status?: SystemStatus;
  metrics?: MetricsSummary;
  isError: boolean;
  isLoading: boolean;
  onRetry: () => void;
}

export function DashboardPage({
  status,
  metrics,
  isError,
  isLoading,
  onRetry,
}: DashboardPageProps) {
  const primaryNode =
    status?.topology.postgres_a.role === 'primary'
      ? 'PostgreSQL A (:5432)'
      : status?.topology.postgres_b.role === 'primary'
      ? 'PostgreSQL B (:5433)'
      : 'Unknown';

  const repl = status?.topology.replication;
  const recentRuns = metrics?.recent_runs || [];
  const chartData = [...recentRuns]
    .reverse()
    .filter((r) => r.recovery_duration_ms > 0)
    .map((r) => ({
      name: `${r.scenario_code} (${r.id.slice(0, 4)})`,
      recoveryMs: r.recovery_duration_ms,
      p95Ms: r.p95_latency_ms,
    }));

  return (
    <motion.div
      className="content"
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.18 }}
    >
      <div className="title">
        <div>
          <div className="eyebrow">POSTGRESQL RESILIENCE / CONTROL ROOM</div>
          <h1>System overview</h1>
          <p>Live cluster health, replication state, and verified recovery measurements.</p>
        </div>
        <div style={{ display: 'flex', gap: 10 }}>
          <button className="btn-secondary" onClick={onRetry}>
            <RefreshCw size={14} /> Refresh
          </button>
          <Link className="primary" to="/playground">
            <Play size={14} fill="currentColor" /> Open playground
          </Link>
        </div>
      </div>

      {(!status?.ready || isError) && (
        <div className="notice">
          <div className="noticeicon">
            <Shield size={18} />
          </div>
          <div>
            <b>
              {isError
                ? 'Public Lab is unreachable or waking from cold start'
                : `Cluster state: ${status?.state || 'initializing'}`}
            </b>
            <p>
              {isError
                ? 'Public Lab instances sleep after 15 minutes of inactivity and take ~60 seconds to wake and bootstrap PostgreSQL + Patroni. Use Team & Environments for always-on Cloudflare Control Plane.'
                : status?.reason || 'Waiting for real cluster readiness checks.'}
            </p>
          </div>
          <span className="state">{isError ? 'OFFLINE' : isLoading ? 'CHECKING' : (status?.state || 'NOT READY').toUpperCase()}</span>
        </div>
      )}

      <div className="statgrid">
        <div className="stat">
          <label>Cluster readiness</label>
          <strong>{isError ? 'Offline' : status?.ready ? 'Ready' : status?.state || 'Checking'}</strong>
          <small className={isError ? 'red' : status?.ready ? 'green' : 'amber'}>
            <i /> {isError ? 'API unreachable' : `Primary: ${primaryNode}`}
          </small>
        </div>

        <div className="stat">
          <label>Replication health</label>
          <strong>{repl?.healthy ? `${repl.lag_bytes} B lag` : repl?.state || 'Unknown'}</strong>
          <small className={repl?.healthy ? 'green' : 'amber'}>
            <i /> {repl?.healthy ? `LSN ${repl.sent_lsn || '—'}` : 'Awaiting streaming WAL'}
          </small>
        </div>

        <div className="stat">
          <label>Latest recovery</label>
          <strong>
            {metrics?.latest_recovery_ms != null ? `${metrics.latest_recovery_ms} ms` : '—'}
          </strong>
          <small className={metrics?.latest_recovery_ms != null ? 'green' : 'neutral'}>
            <i /> {metrics?.latest_recovery_ms != null ? 'Failure to verified write' : 'No verified runs yet'}
          </small>
        </div>

        <div className="stat">
          <label>Boot runs / Error rate</label>
          <strong>
            {metrics ? `${metrics.completed_runs} ok / ${metrics.failed_runs} fail` : '—'}
          </strong>
          <small className="neutral">
            <i />{' '}
            {metrics?.request_error_rate_pct != null
              ? `${metrics.request_error_rate_pct.toFixed(1)}% workload error rate`
              : 'Current boot only'}
          </small>
        </div>
      </div>

      <div className="dashgrid">
        <section className="panel">
          <div className="panelhead">
            <h2>Cluster topology</h2>
            <span>{status?.topology.sampled_at ? 'LIVE API STATE' : 'DISCONNECTED'}</span>
          </div>
          <TopologyDiagram topology={status?.topology} />
          <div className="topologyfoot">
            <span>
              <i className="dotgray" /> Boot ID: {status?.boot_id?.slice(0, 8) || '—'}
            </span>
            <Link to="/topology">
              Detailed topology <ArrowUpRight size={13} />
            </Link>
          </div>
        </section>

        <section className="panel">
          <div className="panelhead">
            <h2>Measured recovery duration (ms)</h2>
            <span>{chartData.length > 0 ? `${chartData.length} RUNS` : 'NO DATA'}</span>
          </div>
          {chartData.length === 0 ? (
            <div className="emptychart">
              <div className="chartglyph">
                <Activity size={20} />
              </div>
              <b>No verified runs yet</b>
              <span>Recovery and latency charts populate only after real backend runs complete.</span>
            </div>
          ) : (
            <div style={{ height: 220, padding: '16px 12px 8px 0' }}>
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={chartData}>
                  <CartesianGrid strokeDasharray="3 3" stroke="var(--line)" />
                  <XAxis dataKey="name" tick={{ fontSize: 10, fill: 'var(--muted)' }} />
                  <YAxis tick={{ fontSize: 10, fill: 'var(--muted)' }} unit=" ms" />
                  <Tooltip
                    contentStyle={{
                      background: 'var(--surface)',
                      border: '1px solid var(--line)',
                      fontSize: 12,
                    }}
                  />
                  <Bar dataKey="recoveryMs" name="Recovery (ms)" fill="var(--mint2)" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </section>
      </div>

      <section className="panel">
        <div className="panelhead">
          <h2>Recent runs (current boot)</h2>
          <span>VOLATILE IN-MEMORY HISTORY</span>
        </div>
        {recentRuns.length === 0 ? (
          <div className="tableempty">
            <div className="emptyicon">
              <FlaskConical size={20} />
            </div>
            <b>No runs recorded in this boot</b>
            <span>Trigger a real failover test in the playground to collect evidence.</span>
            <Link to="/playground">
              Open playground <ArrowUpRight size={14} />
            </Link>
          </div>
        ) : (
          <div className="table-scroll">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Run ID</th>
                  <th>Scenario</th>
                  <th>State</th>
                  <th>Leader transition</th>
                  <th>Recovery</th>
                  <th>SQL</th>
                  <th>Report</th>
                </tr>
              </thead>
              <tbody>
                {recentRuns.slice(0, 8).map((r) => (
                  <tr key={r.id}>
                    <td>
                      <Link to={`/runs/${r.id}`} className="mono-link">
                        {r.id.slice(0, 8)}
                      </Link>
                    </td>
                    <td>
                      <strong>{r.scenario_code}</strong> · {r.scenario_title}
                    </td>
                    <td>
                      <span className={`state-tag ${r.state}`}>{r.state}</span>
                    </td>
                    <td className="mono">
                      {r.original_leader || '—'} → {r.promoted_leader || r.original_leader || '—'}
                    </td>
                    <td className="mono">
                      {r.recovery_duration_ms > 0 ? `${r.recovery_duration_ms} ms` : '—'}
                    </td>
                    <td>{r.sql_verified ? `Verified (:${r.haproxy_routed_port})` : '—'}</td>
                    <td>
                      <Link to={`/reports/${r.id}`} className="mono-link">
                        Inspect
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </motion.div>
  );
}
