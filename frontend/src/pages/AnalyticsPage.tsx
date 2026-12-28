import React from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { motion } from 'framer-motion';
import { Activity, ArrowUpRight, Database } from 'lucide-react';
import { cloudClient } from '../api/cloudClient';
import {
  Area,
  AreaChart,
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
  const [source, setSource] = React.useState<'team' | 'lab'>(() => (teamId ? 'team' : 'lab'));

  const cloudReportsQ = useQuery({
    queryKey: ['cloud-reports-analytics', teamId],
    queryFn: () => cloudClient.listReports(teamId),
    enabled: Boolean(teamId) && source === 'team',
    retry: false,
  });
  const cloudUsageQ = useQuery({
    queryKey: ['cloud-usage-analytics', teamId],
    queryFn: () => cloudClient.getUsage(teamId),
    enabled: Boolean(teamId) && source === 'team',
    retry: false,
  });

  const cloudReports = cloudReportsQ.data?.reports || [];
  const cloudPassed = cloudReports.filter((r) => r.outcome === 'passed').length;
  const cloudFailed = cloudReports.filter((r) => r.outcome === 'failed').length;
  const timedReports = cloudReports.filter((r) => r.rto_ms != null);
  const avgTeamRto = timedReports.length
    ? Math.round(timedReports.reduce((s, r) => s + (r.rto_ms || 0), 0) / timedReports.length)
    : null;
  const sortedRtos = [...timedReports].map((r) => r.rto_ms || 0).sort((a, b) => a - b);
  const p95TeamRto = sortedRtos.length
    ? sortedRtos[Math.min(sortedRtos.length - 1, Math.floor(sortedRtos.length * 0.95))]
    : null;

  const scenarioMap = new Map<
    string,
    { scenario: string; total: number; passed: number; failed: number; rtoSum: number; rtoCount: number; latest: string }
  >();
  for (const r of cloudReports) {
    const code = r.scenario_id || 'unknown';
    const cur = scenarioMap.get(code) || {
      scenario: code,
      total: 0,
      passed: 0,
      failed: 0,
      rtoSum: 0,
      rtoCount: 0,
      latest: r.created_at,
    };
    cur.total += 1;
    if (r.outcome === 'passed') cur.passed += 1;
    else cur.failed += 1;
    if (r.rto_ms != null) {
      cur.rtoSum += r.rto_ms;
      cur.rtoCount += 1;
    }
    if (r.created_at > cur.latest) cur.latest = r.created_at;
    scenarioMap.set(code, cur);
  }
  const scenarioBreakdown = Array.from(scenarioMap.values()).map((s) => ({
    ...s,
    passRate: s.total ? Math.round((s.passed / s.total) * 100) : 0,
    avgRtoMs: s.rtoCount ? Math.round(s.rtoSum / s.rtoCount) : 0,
  }));

  const usage = cloudUsageQ.data;
  const dailySeries = [...(usage?.daily_counters || [])].reverse().map((d) => ({
    date: d.period_day.slice(5),
    writes: d.d1_writes,
    requests: d.worker_requests,
  }));
  const todayWrites = usage?.daily_counters?.[0]?.d1_writes ?? 0;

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
          <div className="eyebrow">ANALYTICS / RELIABILITY TELEMETRY</div>
          <h1>Analytics</h1>
          <p>
            {source === 'team'
              ? 'D1-persisted team reports, scenario pass rates, measured RTO, and free-tier quota telemetry.'
              : `All charts reflect real recorded backend runs from this boot (${metrics?.boot_id?.slice(0, 8) || '—'}). No synthetic or default series are shown.`}
          </p>
        </div>
        <div className="source-switch" role="tablist" aria-label="Analytics data source">
          <button
            type="button"
            className={source === 'team' ? 'active' : ''}
            onClick={() => setSource('team')}
          >
            Cloud Team Workspace
          </button>
          <button
            type="button"
            className={source === 'lab' ? 'active' : ''}
            onClick={() => setSource('lab')}
          >
            Public Cluster Lab
          </button>
        </div>
      </div>

      {source === 'team' ? (
        !teamId ? (
          <section className="panel" style={{ padding: 28 }}>
            <div className="tableempty" style={{ minHeight: 220 }}>
              <div className="emptyicon">
                <Database size={22} />
              </div>
              <b>Sign in to view Cloud Team analytics</b>
              <span>
                Select or create a team in Team &amp; Access, or switch to Public Cluster Lab above.
              </span>
              <div style={{ display: 'flex', gap: 10, marginTop: 8 }}>
                <Link className="primary" to="/teams">
                  Open Team &amp; Access <ArrowUpRight size={14} />
                </Link>
                <button className="btn-secondary" onClick={() => setSource('lab')}>
                  View Public Cluster Lab
                </button>
              </div>
            </div>
          </section>
        ) : (
          <>
            <div className="statgrid">
              <div className="stat">
                <label>Stored team reports</label>
                <strong>{cloudReports.length}</strong>
                <small className={cloudPassed > 0 ? 'green' : 'neutral'}>
                  <i /> {cloudPassed} passed · {cloudFailed} failed
                </small>
              </div>
              <div className="stat">
                <label>Team pass rate</label>
                <strong>
                  {cloudReports.length > 0
                    ? `${Math.round((cloudPassed / cloudReports.length) * 100)}%`
                    : '—'}
                </strong>
                <small className="neutral">
                  <i /> Across all scenarios
                </small>
              </div>
              <div className="stat">
                <label>Avg measured RTO</label>
                <strong>{avgTeamRto != null ? `${avgTeamRto} ms` : '—'}</strong>
                <small className={avgTeamRto != null ? 'green' : 'neutral'}>
                  <i /> {p95TeamRto != null ? `P95: ${p95TeamRto} ms` : 'No timed runs yet'}
                </small>
              </div>
              <div className="stat">
                <label>D1 storage &amp; writes</label>
                <strong>
                  {Math.round((usage?.team_d1_artifact_bytes || 0) / 1024)} KB
                </strong>
                <small className="neutral">
                  <i /> {todayWrites.toLocaleString()} estimated writes today
                </small>
              </div>
            </div>

            {cloudReports.length === 0 ? (
              <section className="panel">
                <div className="tableempty" style={{ minHeight: 220 }}>
                  <div className="emptyicon">
                    <Activity size={22} />
                  </div>
                  <b>No cloud team reports recorded yet</b>
                  <span>Run scenarios in Team Environments to populate D1 reliability analytics.</span>
                  <Link to="/environments">
                    Open Team Environments <ArrowUpRight size={14} />
                  </Link>
                </div>
              </section>
            ) : (
              <>
                <div className="dashgrid">
                  <section className="panel">
                    <div className="panelhead">
                      <h2>Scenario pass vs fail</h2>
                      <span>BY SCENARIO</span>
                    </div>
                    <div style={{ height: 260, padding: '16px 12px 8px 0' }}>
                      <ResponsiveContainer width="100%" height="100%">
                        <BarChart data={scenarioBreakdown}>
                          <CartesianGrid strokeDasharray="3 3" stroke="var(--line)" />
                          <XAxis dataKey="scenario" tick={{ fontSize: 10, fill: 'var(--muted)' }} />
                          <YAxis tick={{ fontSize: 10, fill: 'var(--muted)' }} allowDecimals={false} />
                          <Tooltip
                            contentStyle={{
                              background: 'var(--surface)',
                              border: '1px solid var(--line)',
                              fontSize: 12,
                            }}
                          />
                          <Legend />
                          <Bar dataKey="passed" name="Passed" fill="#22c55e" radius={[4, 4, 0, 0]} />
                          <Bar dataKey="failed" name="Failed" fill="#ef4444" radius={[4, 4, 0, 0]} />
                        </BarChart>
                      </ResponsiveContainer>
                    </div>
                  </section>

                  <section className="panel">
                    <div className="panelhead">
                      <h2>Daily D1 activity (writes &amp; requests)</h2>
                      <span>LAST 14 DAYS</span>
                    </div>
                    {dailySeries.length === 0 ? (
                      <div className="emptychart">
                        <b>No daily usage counters yet</b>
                      </div>
                    ) : (
                      <div style={{ height: 260, padding: '16px 12px 8px 0' }}>
                        <ResponsiveContainer width="100%" height="100%">
                          <AreaChart data={dailySeries}>
                            <CartesianGrid strokeDasharray="3 3" stroke="var(--line)" />
                            <XAxis dataKey="date" tick={{ fontSize: 10, fill: 'var(--muted)' }} />
                            <YAxis tick={{ fontSize: 10, fill: 'var(--muted)' }} />
                            <Tooltip
                              contentStyle={{
                                background: 'var(--surface)',
                                border: '1px solid var(--line)',
                                fontSize: 12,
                              }}
                            />
                            <Legend />
                            <Area
                              type="monotone"
                              dataKey="writes"
                              name="Est. D1 writes"
                              stroke="var(--mint2)"
                              fill="var(--mint-soft)"
                            />
                            <Area
                              type="monotone"
                              dataKey="requests"
                              name="Worker requests"
                              stroke="#e85d2a"
                              fill="rgba(232,93,42,0.18)"
                            />
                          </AreaChart>
                        </ResponsiveContainer>
                      </div>
                    )}
                  </section>
                </div>

                <section className="panel" style={{ marginTop: 18 }}>
                  <div className="panelhead">
                    <h2>Scenario reliability breakdown</h2>
                    <Link to="/environments" className="mono-link">
                      Compare reports in Environments <ArrowUpRight size={13} />
                    </Link>
                  </div>
                  <div className="table-scroll">
                    <table className="data-table">
                      <thead>
                        <tr>
                          <th>Scenario</th>
                          <th>Total runs</th>
                          <th>Passed</th>
                          <th>Failed</th>
                          <th>Pass rate</th>
                          <th>Avg RTO</th>
                          <th>Latest run</th>
                        </tr>
                      </thead>
                      <tbody>
                        {scenarioBreakdown.map((s) => (
                          <tr key={s.scenario}>
                            <td className="mono">
                              <strong>{s.scenario}</strong>
                            </td>
                            <td className="mono">{s.total}</td>
                            <td className="mono" style={{ color: 'var(--mint)' }}>
                              {s.passed}
                            </td>
                            <td className="mono" style={{ color: s.failed ? 'var(--red)' : 'var(--muted)' }}>
                              {s.failed}
                            </td>
                            <td className="mono">{s.passRate}%</td>
                            <td className="mono">{s.rtoCount ? `${s.avgRtoMs} ms` : '—'}</td>
                            <td className="mono">{new Date(s.latest).toLocaleString()}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </section>
              </>
            )}
          </>
        )
      ) : (
        <>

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
        </>
      )}
    </motion.div>
  );
}
