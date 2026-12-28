import React from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { motion } from 'framer-motion';
import { Activity } from 'lucide-react';
import { cloudClient } from '../api/cloudClient';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { MetricsSummary } from '../api/types';

export function AnalyticsPage({ metrics }: { metrics?: MetricsSummary }) {
  const teamId = localStorage.getItem('fc_team_id') || '';
  const cloudReportsQ = useQuery({
    queryKey: ['cloud-reports-analytics', teamId],
    queryFn: () => cloudClient.listReports(teamId),
    enabled: Boolean(teamId),
    retry: false,
  });
  const cloudReports = cloudReportsQ.data?.reports || [];
  const cloudPassed = cloudReports.filter((r) => r.outcome === 'passed').length;

  const runs = metrics?.recent_runs || [];
  const series = [...runs].reverse().map((r) => ({
    label: `${r.scenario_code} (${r.id.slice(0, 4)})`,
    recoveryMs: r.recovery_duration_ms,
    p50: r.p50_latency_ms,
    p95: r.p95_latency_ms,
    p99: r.p99_latency_ms,
    failed: r.failed_requests,
    confirmed: r.transactions.confirmed_writes,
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
          <div className="eyebrow">MEASURED TELEMETRY · CURRENT BOOT</div>
          <h1>Analytics</h1>
          <p>
            All charts reflect real recorded backend runs from this boot ({metrics?.boot_id?.slice(0, 8) || '—'}).
            No synthetic or default series are shown.
          </p>
        </div>
      </div>

      {teamId && cloudReports.length > 0 && (
        <section className="panel" style={{ marginBottom: 18 }}>
          <div className="panelhead">
            <h2>Cloud Team Workspace Analytics ({cloudReports.length} Reports)</h2>
            <Link to="/environments">Open Full Team Dashboard &amp; Reports →</Link>
          </div>
          <div className="statgrid" style={{ padding: 14 }}>
            <div className="stat">
              <label>Cloud Pass Rate</label>
              <strong>{((cloudPassed / cloudReports.length) * 100).toFixed(1)}%</strong>
              <small className="neutral">
                <i /> {cloudPassed} passed / {cloudReports.length} total
              </small>
            </div>
            <div className="stat">
              <label>Latest Cloud Scenario</label>
              <strong>{cloudReports[0].scenario_id.slice(0, 5).toUpperCase()}</strong>
              <small className="neutral">
                <i /> {cloudReports[0].outcome} · {(cloudReports[0].size_bytes / 1024).toFixed(1)} KB
              </small>
            </div>
          </div>
        </section>
      )}

      <div className="statgrid">
        <div className="stat">
          <label>Success rate</label>
          <strong>{metrics?.success_rate_pct != null ? `${metrics.success_rate_pct.toFixed(1)}%` : '—'}</strong>
          <small className="neutral">
            <i /> {metrics ? `${metrics.completed_runs} completed / ${metrics.failed_runs} failed` : 'No data'}
          </small>
        </div>
        <div className="stat">
          <label>Average recovery</label>
          <strong>{metrics?.avg_recovery_ms != null ? `${metrics.avg_recovery_ms.toFixed(0)} ms` : '—'}</strong>
          <small className="neutral">
            <i /> Fault injection to verified write
          </small>
        </div>
        <div className="stat">
          <label>Latest recovery</label>
          <strong>{metrics?.latest_recovery_ms != null ? `${metrics.latest_recovery_ms} ms` : '—'}</strong>
          <small className="neutral">
            <i /> Most recent failover
          </small>
        </div>
        <div className="stat">
          <label>Workload error rate</label>
          <strong>
            {metrics?.request_error_rate_pct != null
              ? `${metrics.request_error_rate_pct.toFixed(1)}%`
              : '—'}
          </strong>
          <small className="neutral">
            <i /> Failed / total attempted SQL writes
          </small>
        </div>
      </div>

      {series.length === 0 ? (
        <section className="panel">
          <div className="tableempty" style={{ minHeight: 240 }}>
            <div className="emptyicon">
              <Activity size={22} />
            </div>
            <b>No recorded measurements in this server boot</b>
            <span>Execute at least one scenario in the playground to populate recovery and latency charts.</span>
            <Link to="/playground">Open playground</Link>
          </div>
        </section>
      ) : (
        <div className="dashgrid">
          <section className="panel">
            <div className="panelhead">
              <h2>Latency percentiles (P50 / P95 / P99 ms)</h2>
              <span>PER RUN</span>
            </div>
            <div style={{ height: 260, padding: '16px 12px 8px 0' }}>
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={series}>
                  <CartesianGrid strokeDasharray="3 3" stroke="var(--line)" />
                  <XAxis dataKey="label" tick={{ fontSize: 10, fill: 'var(--muted)' }} />
                  <YAxis tick={{ fontSize: 10, fill: 'var(--muted)' }} unit=" ms" />
                  <Tooltip
                    contentStyle={{
                      background: 'var(--surface)',
                      border: '1px solid var(--line)',
                      fontSize: 12,
                    }}
                  />
                  <Legend />
                  <Bar dataKey="p50" name="P50 (ms)" fill="#e85d2a" />
                  <Bar dataKey="p95" name="P95 (ms)" fill="#eab308" />
                  <Bar dataKey="p99" name="P99 (ms)" fill="#ef4444" />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </section>

          <section className="panel">
            <div className="panelhead">
              <h2>Confirmed vs failed SQL writes</h2>
              <span>PER RUN</span>
            </div>
            <div style={{ height: 260, padding: '16px 12px 8px 0' }}>
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={series}>
                  <CartesianGrid strokeDasharray="3 3" stroke="var(--line)" />
                  <XAxis dataKey="label" tick={{ fontSize: 10, fill: 'var(--muted)' }} />
                  <YAxis tick={{ fontSize: 10, fill: 'var(--muted)' }} />
                  <Tooltip
                    contentStyle={{
                      background: 'var(--surface)',
                      border: '1px solid var(--line)',
                      fontSize: 12,
                    }}
                  />
                  <Legend />
                  <Bar dataKey="confirmed" name="Confirmed writes" fill="#22c55e" />
                  <Bar dataKey="failed" name="Failed writes" fill="#ef4444" />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </section>
        </div>
      )}
    </motion.div>
  );
}
