import React from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { motion } from 'framer-motion';
import {
  Activity,
  ArrowUpRight,
  CheckCircle2,
  Database,
  FlaskConical,
  Play,
  RefreshCw,
  Server,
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
import { cloudClient } from '../api/cloudClient';
import type { MetricsSummary, SystemStatus } from '../api/types';
import { TeamTopologyGraphic } from '../components/TeamTopologyGraphic';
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
  const teamId = localStorage.getItem('fc_team_id') || '';
  const [source, setSource] = React.useState<'team' | 'lab'>(() => (teamId ? 'team' : 'lab'));

  const envsQ = useQuery({
    queryKey: ['dashboard-cloud-envs', teamId],
    queryFn: () => cloudClient.listEnvironments(teamId),
    enabled: Boolean(teamId) && source === 'team',
    retry: false,
  });
  const agentsQ = useQuery({
    queryKey: ['dashboard-cloud-agents', teamId],
    queryFn: () => cloudClient.listAgents(teamId),
    enabled: Boolean(teamId) && source === 'team',
    retry: false,
  });
  const jobsQ = useQuery({
    queryKey: ['dashboard-cloud-jobs', teamId],
    queryFn: () => cloudClient.listJobs(teamId),
    enabled: Boolean(teamId) && source === 'team',
    retry: false,
  });
  const reportsQ = useQuery({
    queryKey: ['dashboard-cloud-reports', teamId],
    queryFn: () => cloudClient.listReports(teamId),
    enabled: Boolean(teamId) && source === 'team',
    retry: false,
  });

  const envs = envsQ.data?.environments || [];
  const agents = agentsQ.data?.agents || [];
  const onlineAgents = agents.filter(
    (a) =>
      a.status === 'online' &&
      Boolean(a.last_seen_at) &&
      Date.now() - Date.parse(a.last_seen_at as string) < 120_000,
  );
  const activeEnv =
    envs.find((e) => e.id === onlineAgents[0]?.environment_id) || envs[0];
  const cloudJobs = jobsQ.data?.jobs || [];
  const cloudReports = reportsQ.data?.reports || [];
  const cloudPassed = cloudReports.filter((r) => r.outcome === 'passed').length;
  const cloudPassRate = cloudReports.length
    ? Math.round((cloudPassed / cloudReports.length) * 100)
    : 0;
  const timedReports = cloudReports.filter((r) => r.rto_ms != null);
  const avgTeamRto = timedReports.length
    ? Math.round(
        timedReports.reduce((acc, r) => acc + (r.rto_ms || 0), 0) / timedReports.length,
      )
    : null;
  const teamChartData = [...cloudReports]
    .slice(0, 12)
    .reverse()
    .map((r) => ({
      name: `${r.scenario_id.slice(0, 5).toUpperCase()} (${r.id.slice(0, 4)})`,
      recoveryMs: r.rto_ms ?? 0,
    }));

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
          <p>
            {source === 'team'
              ? 'Live Cloud Team Workspace health, connected agents, topology, and verified reports.'
              : 'Live Public Cluster Lab health, replication state, and verified recovery measurements.'}
          </p>
        </div>
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
          <div className="source-switch" role="tablist" aria-label="Dashboard data source">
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
          <button
            className="btn-secondary"
            onClick={() => {
              if (source === 'team') {
                envsQ.refetch();
                agentsQ.refetch();
                jobsQ.refetch();
                reportsQ.refetch();
              } else {
                onRetry();
              }
            }}
          >
            <RefreshCw size={14} /> Refresh
          </button>
          {source === 'team' ? (
            <Link className="primary" to="/environments">
              <Server size={14} /> Team environments
            </Link>
          ) : (
            <Link className="primary" to="/playground">
              <Play size={14} fill="currentColor" /> Open playground
            </Link>
          )}
        </div>
      </div>

      {source === 'team' ? (
        !teamId ? (
          <section className="panel" style={{ padding: 28 }}>
            <div className="tableempty" style={{ minHeight: 200 }}>
              <div className="emptyicon">
                <Database size={22} />
              </div>
              <b>Sign in to view your Cloud Team Workspace</b>
              <span>
                Connect your GitHub account and select a team in Team &amp; Access, or switch to
                the Public Cluster Lab above.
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
                <label>Connected agents</label>
                <strong>{onlineAgents.length} online</strong>
                <small className={onlineAgents.length > 0 ? 'green' : 'amber'}>
                  <i /> {agents.length} registered in workspace
                </small>
              </div>
              <div className="stat">
                <label>Team environments</label>
                <strong>{envs.length}</strong>
                <small className="neutral">
                  <i /> {activeEnv ? `Active: ${activeEnv.name}` : 'No environments yet'}
                </small>
              </div>
              <div className="stat">
                <label>Verification pass rate</label>
                <strong>{cloudReports.length > 0 ? `${cloudPassRate}%` : '—'}</strong>
                <small className={cloudPassed > 0 ? 'green' : 'neutral'}>
                  <i /> {cloudPassed} passed of {cloudReports.length} D1 reports
                </small>
              </div>
              <div className="stat">
                <label>Avg measured RTO</label>
                <strong>{avgTeamRto != null ? `${avgTeamRto} ms` : '—'}</strong>
                <small className={avgTeamRto != null ? 'green' : 'neutral'}>
                  <i /> {timedReports.length} timed failover reports
                </small>
              </div>
            </div>

            <div className="dashgrid">
              <section className="panel">
                <div className="panelhead">
                  <h2>{activeEnv ? `Discovered topology · ${activeEnv.name}` : 'Team topology'}</h2>
                  <span>{onlineAgents.length > 0 ? 'AGENT ONLINE' : 'NO ONLINE AGENT'}</span>
                </div>
                <TeamTopologyGraphic env={activeEnv} />
                <div className="topologyfoot">
                  <span>
                    <CheckCircle2 size={13} style={{ display: 'inline', verticalAlign: 'middle' }} />{' '}
                    {envs.length} environment(s) · {cloudJobs.length} job(s)
                  </span>
                  <Link to="/topology">
                    Detailed topology <ArrowUpRight size={13} />
                  </Link>
                </div>
              </section>

              <section className="panel">
                <div className="panelhead">
                  <h2>Measured recovery duration (ms)</h2>
                  <span>{teamChartData.length > 0 ? `${teamChartData.length} REPORTS` : 'NO DATA'}</span>
                </div>
                {teamChartData.length === 0 ? (
                  <div className="emptychart">
                    <div className="chartglyph">
                      <Activity size={20} />
                    </div>
                    <b>No cloud team reports yet</b>
                    <span>Run a scenario from Team Environments to collect verified D1 evidence.</span>
                  </div>
                ) : (
                  <div style={{ height: 240, padding: '16px 12px 8px 0' }}>
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart data={teamChartData}>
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
                        <Bar
                          dataKey="recoveryMs"
                          name="RTO (ms)"
                          fill="var(--mint2)"
                          radius={[4, 4, 0, 0]}
                        />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                )}
              </section>
            </div>

            <section className="panel">
              <div className="panelhead">
                <h2>Recent cloud team jobs</h2>
                <Link to="/history" className="mono-link">
                  Full run history <ArrowUpRight size={13} />
                </Link>
              </div>
              {cloudJobs.length === 0 ? (
                <div className="tableempty">
                  <div className="emptyicon">
                    <FlaskConical size={20} />
                  </div>
                  <b>No cloud jobs recorded yet</b>
                  <span>Trigger a scenario in Team Environments to generate D1-backed evidence.</span>
                  <Link to="/environments">
                    Open Team Environments <ArrowUpRight size={14} />
                  </Link>
                </div>
              ) : (
                <div className="table-scroll">
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>Job ID</th>
                        <th>Scenario</th>
                        <th>Status</th>
                        <th>Created</th>
                        <th>Inspect</th>
                      </tr>
                    </thead>
                    <tbody>
                      {cloudJobs.slice(0, 8).map((j) => (
                        <tr key={j.id}>
                          <td className="mono">{j.id.slice(0, 8)}</td>
                          <td>
                            <strong>{j.scenario_id}</strong>
                          </td>
                          <td>
                            <span className={`state-tag ${j.status}`}>{j.status}</span>
                          </td>
                          <td className="mono">{new Date(j.created_at).toLocaleString()}</td>
                          <td>
                            <Link to="/environments" className="mono-link">
                              Open workspace
                            </Link>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          </>
        )
      ) : (
        <>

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
        </>
      )}
    </motion.div>
  );
}
