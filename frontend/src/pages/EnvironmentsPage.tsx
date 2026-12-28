import React from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Activity,
  BarChart3,
  CheckCircle2,
  Copy,
  Database,
  Download,
  Eye,
  GitBranch,
  Play,
  Plus,
  Server,
  ShieldCheck,
  Terminal,
  Trash2,
  XCircle,
} from 'lucide-react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { toast } from 'sonner';
import { cloudClient, CLOUD_API_URL } from '../api/cloudClient';
import { TeamTopologyGraphic } from '../components/TeamTopologyGraphic';

function parseJSONSafe<T>(raw: string | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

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

function getScenarioPrereqs(
  scenarioId: string,
  caps: DiscoveredCaps,
  destructiveEnabled: boolean,
  isProd: boolean
): Array<{ label: string; ok: boolean }> {
  const base = [{ label: 'PostgreSQL', ok: Boolean(caps.postgres_connected) }];
  if (scenarioId === 'fc-06-replication-health' || scenarioId === 'fc-05-tx-uncertainty') return base;
  base.push({ label: isProd ? 'Non-prod env' : 'Destructive enabled', ok: !isProd && destructiveEnabled });
  if (scenarioId === 'fc-01-primary-crash') {
    base.push({ label: 'Failover adapter', ok: Boolean(caps.has_failover_adapter) });
  } else if (scenarioId === 'fc-02-planned-switchover') {
    base.push({ label: 'Replica', ok: Boolean(caps.has_replica) });
    base.push({ label: 'Patroni', ok: Boolean(caps.has_patroni) });
  } else if (scenarioId === 'fc-03-network-interruption' || scenarioId === 'fc-04-network-latency') {
    base.push({ label: 'Toxiproxy', ok: Boolean(caps.has_toxiproxy) });
  } else if (scenarioId === 'fc-07-dcs-isolation') {
    base.push({ label: 'DCS adapter', ok: Boolean(caps.has_dcs_isolation_adapter) });
  }
  return base;
}

export function EnvironmentsPage() {
  const qc = useQueryClient();
  const teamId = localStorage.getItem('fc_team_id') || '';

  const [tab, setTab] = React.useState<'scenarios' | 'setup' | 'reports' | 'topology'>('scenarios');
  const [envName, setEnvName] = React.useState('');
  const [envClass, setEnvClass] = React.useState<'staging' | 'dev' | 'production'>('staging');
  const [allowDestructive, setAllowDestructive] = React.useState(false);
  const [selectedEnvId, setSelectedEnvId] = React.useState('');
  const [agentName, setAgentName] = React.useState('');
  const [arch, setArch] = React.useState<'amd64' | 'arm64'>('amd64');
  const [enrollCode, setEnrollCode] = React.useState<string | null>(null);
  const [enrolledEnvName, setEnrolledEnvName] = React.useState<string>('');
  const [scenarioFilter, setScenarioFilter] = React.useState<'all' | 'ready' | 'blocked'>('all');
  const [jobFilter, setJobFilter] = React.useState<'all' | 'passed' | 'failed' | 'active'>('all');
  const [reportScenarioFilter, setReportScenarioFilter] = React.useState<string>('all');
  const [inspectJobId, setInspectJobId] = React.useState<string>('');
  const [inspectReportId, setInspectReportId] = React.useState<string>('');
  const [cmpA, setCmpA] = React.useState('');
  const [cmpB, setCmpB] = React.useState('');
  const inspectorRef = React.useRef<HTMLElement | null>(null);

  const openInspector = (jobId: string, reportId = '') => {
    setInspectJobId(jobId);
    setInspectReportId(reportId);
    setTimeout(() => inspectorRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 60);
  };

  useQuery({
    queryKey: ['cloud-me-csrf'],
    queryFn: cloudClient.getMe,
    enabled: Boolean(teamId),
    retry: false,
  });

  const envsQuery = useQuery({
    queryKey: ['cloud-envs', teamId],
    queryFn: () => cloudClient.listEnvironments(teamId),
    enabled: Boolean(teamId),
    refetchInterval: 8000,
  });

  const envs = envsQuery.data?.environments || [];
  const activeEnv = envs.find((e) => e.id === selectedEnvId) || envs[0];
  const activeEnvId = activeEnv?.id || '';

  const agentsQuery = useQuery({
    queryKey: ['cloud-agents', teamId],
    queryFn: () => cloudClient.listAgents(teamId),
    enabled: Boolean(teamId),
    refetchInterval: 5000,
  });

  const scenariosQuery = useQuery({
    queryKey: ['cloud-env-scenarios', teamId, activeEnvId],
    queryFn: () => cloudClient.getEnvScenarios(teamId, activeEnvId),
    enabled: Boolean(teamId && activeEnvId),
    refetchInterval: 6000,
  });

  const jobsQuery = useQuery({
    queryKey: ['cloud-jobs', teamId],
    queryFn: () => cloudClient.listJobs(teamId),
    enabled: Boolean(teamId),
    refetchInterval: 4000,
  });

  const reportsQuery = useQuery({
    queryKey: ['cloud-reports', teamId],
    queryFn: () => cloudClient.listReports(teamId),
    enabled: Boolean(teamId),
    refetchInterval: 8000,
  });

  const usageQuery = useQuery({
    queryKey: ['cloud-usage', teamId],
    queryFn: () => cloudClient.getUsage(teamId),
    enabled: Boolean(teamId),
  });

  const jobDetailQuery = useQuery({
    queryKey: ['cloud-job-detail', teamId, inspectJobId],
    queryFn: () => cloudClient.getJob(teamId, inspectJobId),
    enabled: Boolean(teamId && inspectJobId),
    refetchInterval: 3000,
  });

  const effectiveReportId = inspectReportId || jobDetailQuery.data?.report?.id || '';
  const reportJsonQuery = useQuery({
    queryKey: ['cloud-report-json', teamId, effectiveReportId],
    queryFn: () => cloudClient.getReportJson(teamId, effectiveReportId),
    enabled: Boolean(teamId && effectiveReportId),
  });

  const compareQuery = useQuery({
    queryKey: ['cloud-compare', teamId, cmpA, cmpB],
    queryFn: () => cloudClient.compareReports(teamId, cmpA, cmpB),
    enabled: Boolean(teamId && cmpA && cmpB && cmpA !== cmpB),
  });

  const oneClickConnectMut = useMutation({
    mutationFn: async () => {
      const cleanName = envName.trim();
      const env = await cloudClient.createEnvironment(teamId, {
        name: cleanName,
        env_class: envClass,
        is_destructive_enabled: envClass !== 'production' && allowDestructive,
      });
      const defaultAgent = (agentName.trim() || `${cleanName}-agent`).slice(0, 64);
      const enroll = await cloudClient.createAgentEnrollment(teamId, env.id, defaultAgent);
      return { env, enroll };
    },
    onSuccess: ({ env, enroll }) => {
      setEnvName('');
      setAgentName('');
      setSelectedEnvId(env.id);
      setEnrolledEnvName(env.name);
      setEnrollCode(enroll.enrollment_code);
      setTab('setup');
      toast.success(`Environment "${env.name}" created & agent token ready!`);
      void qc.invalidateQueries({ queryKey: ['cloud-envs', teamId] });
      void qc.invalidateQueries({ queryKey: ['cloud-agents', teamId] });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const updateEnvMut = useMutation({
    mutationFn: (payload: { is_destructive_enabled: boolean; require_two_person_approval: boolean }) =>
      cloudClient.updateEnvironment(teamId, activeEnvId, payload),
    onSuccess: () => {
      toast.success('Environment safety settings updated');
      void qc.invalidateQueries({ queryKey: ['cloud-envs', teamId] });
      void qc.invalidateQueries({ queryKey: ['cloud-env-scenarios', teamId, activeEnvId] });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const createAgentMut = useMutation({
    mutationFn: () =>
      cloudClient.createAgentEnrollment(
        teamId,
        activeEnvId,
        (agentName.trim() || `${activeEnv?.name || 'pg'}-agent`).slice(0, 64)
      ),
    onSuccess: (res) => {
      setAgentName('');
      setEnrolledEnvName(activeEnv?.name || 'environment');
      setEnrollCode(res.enrollment_code);
      setTab('setup');
      toast.success('Agent enrollment code generated (expires in 24h)');
      void qc.invalidateQueries({ queryKey: ['cloud-agents', teamId] });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const submitJobMut = useMutation({
    mutationFn: (scenarioId: string) => cloudClient.createJob(teamId, activeEnvId, scenarioId),
    onSuccess: (job) => {
      openInspector(job.id);
      toast.success(`Job ${job.id.slice(0, 8)} queued (${job.status})`);
      void qc.invalidateQueries({ queryKey: ['cloud-jobs', teamId] });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const approveJobMut = useMutation({
    mutationFn: (jobId: string) => cloudClient.approveJob(teamId, jobId),
    onSuccess: () => {
      toast.success('Job approved and queued for agent execution');
      void qc.invalidateQueries({ queryKey: ['cloud-jobs', teamId] });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const revokeAgentMut = useMutation({
    mutationFn: (agentId: string) => cloudClient.revokeAgent(teamId, agentId),
    onSuccess: () => {
      toast.success('Agent revoked immediately');
      void qc.invalidateQueries({ queryKey: ['cloud-agents', teamId] });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const switchAgentMut = useMutation({
    mutationFn: async (oldAgent: { id: string; environment_id: string; name: string; status: string }) => {
      if (oldAgent.status !== 'revoked') {
        await cloudClient.revokeAgent(teamId, oldAgent.id);
      }
      const nextName = `${oldAgent.name.replace(/-next$/, '')}-next`.slice(0, 64);
      return cloudClient.createAgentEnrollment(teamId, oldAgent.environment_id, nextName);
    },
    onSuccess: (res) => {
      setEnrolledEnvName(activeEnv?.name || 'environment');
      setEnrollCode(res.enrollment_code);
      setTab('setup');
      toast.success('Old agent revoked & new enrollment code generated!');
      void qc.invalidateQueries({ queryKey: ['cloud-agents', teamId] });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const deleteReportMut = useMutation({
    mutationFn: (reportId: string) => cloudClient.deleteReport(teamId, reportId),
    onSuccess: () => {
      toast.success('Report deleted and D1 quota freed');
      void qc.invalidateQueries({ queryKey: ['cloud-reports', teamId] });
      void qc.invalidateQueries({ queryKey: ['cloud-usage', teamId] });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  if (!teamId) {
    return (
      <div className="content">
        <div className="notice">
          <div>
            <b>Select or create a team workspace first</b>
            <p>Go to Team &amp; Access to sign in with GitHub and select your workspace.</p>
          </div>
          <Link className="primary" to="/team">
            Open Team &amp; Access
          </Link>
        </div>
      </div>
    );
  }

  const isAgentOnline = (a: { status: string; last_seen_at?: string | null }) =>
    a.status === 'online' &&
    Boolean(a.last_seen_at) &&
    Date.now() - Date.parse(a.last_seen_at as string) < 120_000;
  const agents = agentsQuery.data?.agents || [];
  const jobs = jobsQuery.data?.jobs || [];
  const reports = reportsQuery.data?.reports || [];
  const onlineAgents = agents.filter(isAgentOnline).length;
  const activeEnvOnlineAgents = agents.filter(
    (a) => a.environment_id === activeEnvId && isAgentOnline(a)
  ).length;
  const completedJobs = jobs.filter((j) => ['passed', 'failed'].includes(j.status));
  const passedJobs = jobs.filter((j) => j.status === 'passed').length;
  const passRate = completedJobs.length > 0 ? ((passedJobs / completedJobs.length) * 100).toFixed(1) : '—';

  const activeCaps = parseJSONSafe<DiscoveredCaps>(activeEnv?.capabilities_json, {});
  const isDestructiveOn = Boolean(activeEnv?.is_destructive_enabled);
  const isTwoPersonOn = activeEnv?.require_two_person_approval !== 0 && activeEnv?.require_two_person_approval !== false;
  const isProdEnv = activeEnv?.env_class === 'production';

  const cloudUrl = CLOUD_API_URL || window.location.origin;
  const installCmd = enrollCode
    ? `curl -fsSL https://raw.githubusercontent.com/nachiketkul10-07/FailoverCheck/main/packaging/systemd/install.sh | sudo FC_CLOUD_URL="${cloudUrl}" FC_ENROLL_CODE="${enrollCode}" FC_ARCH="${arch}" bash`
    : '';

  const filteredReports = reports.filter(
    (r) => reportScenarioFilter === 'all' || r.scenario_id === reportScenarioFilter
  );
  const chartData = [...filteredReports]
    .slice(0, 12)
    .reverse()
    .map((r) => ({
      label: `${r.scenario_id.slice(0, 5).toUpperCase()} (${r.id.slice(0, 4)})`,
      rtoMs: r.rto_ms ?? 0,
      sizeKB: Math.round((r.size_bytes / 1024) * 10) / 10,
    }));

  const usage = usageQuery.data;
  const todayWrites = usage?.daily_counters?.[0]?.d1_writes ?? 0;
  const usageSeries = [...(usage?.daily_counters || [])]
    .slice(0, 14)
    .reverse()
    .map((d) => ({
      day: d.period_day.slice(5),
      writes: d.d1_writes,
      requests: d.worker_requests,
    }));

  const filteredScenarios = (scenariosQuery.data?.scenarios || []).filter((s) => {
    if (scenarioFilter === 'ready') return s.supported;
    if (scenarioFilter === 'blocked') return !s.supported;
    return true;
  });

  const filteredJobs = jobs.filter((j) => {
    if (jobFilter === 'passed') return j.status === 'passed';
    if (jobFilter === 'failed') return j.status === 'failed';
    if (jobFilter === 'active') return ['pending_approval', 'queued', 'leased', 'running'].includes(j.status);
    return true;
  });

  const inspectedJson = reportJsonQuery.data as Record<string, any> | undefined;

  return (
    <div className="content">
      <div className="title">
        <div>
          <span className="eyebrow">CLOUD CONTROL PLANE · TEAM WORKSPACE</span>
          <h1>Environments, Agents &amp; Reports</h1>
          <p>
            Manage PostgreSQL environments, pair native Linux agents, execute tests, and inspect D1 evidence reports.
          </p>
        </div>
        <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
          {envs.length > 0 && (
            <select
              className="select-input"
              aria-label="Active Environment"
              value={activeEnvId}
              onChange={(e) => setSelectedEnvId(e.target.value)}
            >
              {envs.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.name} ({e.env_class})
                </option>
              ))}
            </select>
          )}
          <button className="primary" onClick={() => setTab('setup')}>
            <Plus size={14} /> Connect Database
          </button>
        </div>
      </div>

      {/* Compact Top KPI Strip */}
      <div className="statgrid">
        <div className="stat">
          <label>Total Cloud Runs</label>
          <strong>{jobs.length}</strong>
          <small className="neutral">
            <i /> {passedJobs} passed · {jobs.filter((j) => j.status === 'failed').length} failed
          </small>
        </div>
        <div className="stat">
          <label>Team Pass Rate</label>
          <strong>{passRate === '—' ? '—' : `${passRate}%`}</strong>
          <small className="green">
            <i /> {reports.length} D1 evidence reports
          </small>
        </div>
        <div className="stat">
          <label>Agents &amp; PostgreSQL</label>
          <strong>{onlineAgents} online</strong>
          <small className={activeCaps.postgres_connected ? 'green' : 'amber'}>
            <i /> {activeCaps.postgres_connected ? 'PostgreSQL Connected' : 'Waiting for PG probe'}
          </small>
        </div>
        <div className="stat">
          <label>D1 Free-Tier Usage</label>
          <strong>{usage ? `${(usage.team_d1_artifact_bytes / 1024).toFixed(1)} KB` : '—'}</strong>
          <small className="neutral">
            <i /> {todayWrites.toLocaleString()} / {(usage?.caps.d1DailyWritesCap ?? 80000).toLocaleString()} daily writes
          </small>
        </div>
      </div>

      {/* Clean Segmented SaaS Tabs */}
      <div className="saas-tabs" role="tablist">
        <button className={`saas-tab ${tab === 'scenarios' ? 'active' : ''}`} onClick={() => setTab('scenarios')}>
          <Play size={14} /> Scenarios &amp; Jobs ({jobs.length})
        </button>
        <button className={`saas-tab ${tab === 'setup' ? 'active' : ''}`} onClick={() => setTab('setup')}>
          <Terminal size={14} /> Setup &amp; Agents ({agents.length})
        </button>
        <button className={`saas-tab ${tab === 'reports' ? 'active' : ''}`} onClick={() => setTab('reports')}>
          <BarChart3 size={14} /> Reports &amp; Analytics ({reports.length})
        </button>
        <button className={`saas-tab ${tab === 'topology' ? 'active' : ''}`} onClick={() => setTab('topology')}>
          <GitBranch size={14} /> Live Topology
        </button>
      </div>

      {/* TAB 1: SCENARIOS & JOBS */}
      {tab === 'scenarios' && (
        <>
          <div className="dashgrid">
            <section className="panel">
              <div className="panelhead">
                <h2>Scenario Capability Matrix — {activeEnv?.name || 'None'}</h2>
                <div style={{ display: 'flex', gap: 6 }}>
                  {(['all', 'ready', 'blocked'] as const).map((f) => (
                    <button key={f} className={scenarioFilter === f ? 'primary' : 'btn-secondary'} onClick={() => setScenarioFilter(f)}>
                      {f}
                    </button>
                  ))}
                </div>
              </div>
              {!activeEnvId ? (
                <div className="topo-wrap">
                  <div className="notice">
                    <div>
                      <b>No environment selected</b>
                      <p>Switch to the Setup &amp; Agents tab to register a PostgreSQL database in 1 click.</p>
                    </div>
                  </div>
                </div>
              ) : (
                <>
                  {activeEnvOnlineAgents === 0 && (
                    <div className="topo-wrap" style={{ paddingBottom: 0 }}>
                      <div className="notice">
                        <div>
                          <b>No active agent is currently polling for {activeEnv?.name}</b>
                          <p>
                            Queued jobs will wait until an online <code>fc-agent</code> connects. Start your agent or switch to Setup &amp; Agents.
                          </p>
                        </div>
                        <button className="btn-secondary" onClick={() => setTab('setup')}>
                          Setup &amp; Agents
                        </button>
                      </div>
                    </div>
                  )}
                  <div className="table-scroll">
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>Scenario &amp; Prerequisites</th>
                        <th>Status</th>
                        <th>Run</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredScenarios.map((s) => {
                        const prereqs = getScenarioPrereqs(s.id, activeCaps, isDestructiveOn, isProdEnv);
                        return (
                          <tr key={s.id}>
                            <td>
                              <div>
                                <b>{s.code}</b> · {s.title}
                              </div>
                              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 4 }}>
                                {prereqs.map((p) => (
                                  <span key={p.label} className={`state-tag ${p.ok ? 'healthy' : ''}`} style={{ fontSize: 11 }}>
                                    {p.ok ? '✓' : '✗'} {p.label}
                                  </span>
                                ))}
                              </div>
                            </td>
                            <td>
                              {s.supported ? (
                                <span className="state-tag healthy">
                                  <CheckCircle2 size={12} style={{ marginRight: 4 }} />
                                  Ready
                                </span>
                              ) : (
                                <span className="state-tag">{s.support_reason}</span>
                              )}
                            </td>
                            <td>
                              <button
                                className="primary"
                                disabled={!s.supported || submitJobMut.isPending}
                                onClick={() => submitJobMut.mutate(s.id)}
                              >
                                <Play size={12} /> Run
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                  </div>
                </>
              )}
            </section>

            <section className="panel">
              <div className="panelhead">
                <h2>Job Queue &amp; Live Progress</h2>
                <div style={{ display: 'flex', gap: 6 }}>
                  {(['all', 'passed', 'failed', 'active'] as const).map((f) => (
                    <button key={f} className={jobFilter === f ? 'primary' : 'btn-secondary'} onClick={() => setJobFilter(f)}>
                      {f}
                    </button>
                  ))}
                </div>
              </div>
              <div className="table-scroll">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Job</th>
                      <th>Scenario</th>
                      <th>Status</th>
                      <th>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredJobs.slice(0, 12).map((j) => (
                      <tr key={j.id}>
                        <td className="mono">{j.id.slice(0, 8)}</td>
                        <td className="mono">{j.scenario_id}</td>
                        <td>
                          <span className={`state-tag ${j.status === 'passed' ? 'healthy' : j.status === 'failed' ? 'failed' : ''}`}>
                            {j.status}
                          </span>
                        </td>
                        <td>
                          <button
                            className="btn-secondary"
                            onClick={() => openInspector(j.id, reports.find((r) => r.job_id === j.id)?.id || '')}
                          >
                            <Eye size={12} /> Inspect
                          </button>
                          {j.status === 'pending_approval' && (
                            <button className="btn-secondary" style={{ marginLeft: 6 }} onClick={() => approveJobMut.mutate(j.id)}>
                              Approve
                            </button>
                          )}
                          {['pending_approval', 'queued', 'leased', 'running'].includes(j.status) && (
                            <button className="btn-danger" style={{ marginLeft: 6 }} onClick={() => cloudClient.cancelJob(teamId, j.id)}>
                              <XCircle size={12} /> Cancel
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          </div>
        </>
      )}

      {/* TAB 2: SETUP & AGENTS */}
      {tab === 'setup' && (
        <>
          <div className="dashgrid">
            <section className="panel">
              <div className="panelhead">
                <h2>1-Click Connect Database &amp; Agent</h2>
                <span>INSTANT SETUP</span>
              </div>
              <div className="topo-wrap form-grid">
                <label className="form-field">
                  Database / Environment Name
                  <input value={envName} onChange={(e) => setEnvName(e.target.value)} placeholder="e.g. my-app-staging-pg" />
                </label>
                <label className="form-field">
                  Environment Class
                  <select className="select-input" value={envClass} onChange={(e) => setEnvClass(e.target.value as 'staging' | 'dev' | 'production')}>
                    <option value="staging">staging (recommended)</option>
                    <option value="dev">dev</option>
                    <option value="production">production (read-only locked)</option>
                  </select>
                </label>
                {envClass !== 'production' && (
                  <label className="form-field" style={{ flexDirection: 'row', alignItems: 'center' }}>
                    <input type="checkbox" checked={allowDestructive} onChange={(e) => setAllowDestructive(e.target.checked)} />
                    Enable destructive failover tests (requires Patroni/adapter)
                  </label>
                )}
                <button className="primary" disabled={!envName.trim() || oneClickConnectMut.isPending} onClick={() => oneClickConnectMut.mutate()}>
                  <Plus size={14} /> Connect Database &amp; Get Install Link
                </button>
              </div>
            </section>

            <section className="panel">
              <div className="panelhead">
                <h2>Safety Controls &amp; Agent Pairing</h2>
                <span>OUTBOUND HTTPS</span>
              </div>
              <div className="topo-wrap form-grid">
                {activeEnv && !isProdEnv && (
                  <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                    <button
                      className={isDestructiveOn ? 'primary' : 'btn-secondary'}
                      disabled={updateEnvMut.isPending}
                      onClick={() => updateEnvMut.mutate({ is_destructive_enabled: !isDestructiveOn, require_two_person_approval: isTwoPersonOn })}
                    >
                      <ShieldCheck size={13} /> {isDestructiveOn ? 'Destructive Tests: ON' : 'Enable Destructive Tests'}
                    </button>
                    <button
                      className={isTwoPersonOn ? 'btn-secondary' : 'primary'}
                      disabled={updateEnvMut.isPending}
                      onClick={() => updateEnvMut.mutate({ is_destructive_enabled: isDestructiveOn, require_two_person_approval: !isTwoPersonOn })}
                    >
                      {isTwoPersonOn ? '2-Person Approval: ON' : '2-Person Approval: OFF'}
                    </button>
                  </div>
                )}
                <label className="form-field">
                  New Agent Name (optional)
                  <input value={agentName} onChange={(e) => setAgentName(e.target.value)} placeholder={activeEnv ? `${activeEnv.name}-agent` : 'db-agent-01'} />
                </label>
                <button className="btn-secondary" disabled={!activeEnvId || createAgentMut.isPending} onClick={() => createAgentMut.mutate()}>
                  <Terminal size={14} /> Generate Install Command for Selected Env
                </button>
              </div>
            </section>
          </div>

          {enrollCode && (
            <section className="panel" style={{ borderColor: 'var(--mint)' }}>
              <div className="panelhead">
                <h2>Guided Agent Setup — {enrolledEnvName}</h2>
                <div style={{ display: 'flex', gap: 8 }}>
                  <button className={arch === 'amd64' ? 'primary' : 'btn-secondary'} onClick={() => setArch('amd64')}>
                    Linux x86_64
                  </button>
                  <button className={arch === 'arm64' ? 'primary' : 'btn-secondary'} onClick={() => setArch('arm64')}>
                    Linux ARM64
                  </button>
                </div>
              </div>
              <div className="topo-wrap" style={{ display: 'grid', gap: 12 }}>
                <div>
                  <b>Step 1 — Run this one-line installer on your Linux database host:</b>
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 6 }}>
                    <code className="mono" style={{ flex: 1, padding: 10, background: 'var(--surface2)', borderRadius: 6, overflowX: 'auto' }}>
                      {installCmd}
                    </code>
                    <button
                      className="primary"
                      onClick={() => {
                        void navigator.clipboard.writeText(installCmd);
                        toast.success('Install command copied!');
                      }}
                    >
                      <Copy size={14} /> Copy
                    </button>
                  </div>
                </div>
                <div>
                  <b>Step 2 — Add your PostgreSQL connection string locally (never sent to cloud):</b>
                  <p style={{ marginTop: 4 }}>
                    Edit <code>/etc/failovercheck/agent.json</code> and set <code>"writer_dsn": "postgres://user:pass@127.0.0.1:5432/dbname?sslmode=require"</code> and <code>"lab_schema": "failovercheck_lab"</code>.
                  </p>
                </div>
                <div>
                  <b>Step 3 — Start the agent service:</b>
                  <p style={{ marginTop: 4 }}>
                    Run <code>sudo systemctl enable --now fc-agent</code>. Within 5–30 seconds, your agent appears <b>online</b> below.
                  </p>
                </div>
              </div>
            </section>
          )}

          <section className="panel">
            <div className="panelhead">
              <h2>Connected Agents (Switch / Revoke)</h2>
              <span>AUTO-REFRESH 5S</span>
            </div>
            <div className="table-scroll">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Name</th>
                    <th>Status</th>
                    <th>Host / Arch</th>
                    <th>Last Seen</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {agents.length === 0 ? (
                    <tr>
                      <td colSpan={5}>No agents paired yet. Use 1-Click Connect above.</td>
                    </tr>
                  ) : (
                    agents.map((a) => (
                      <tr key={a.id}>
                        <td>
                          <Server size={13} style={{ marginRight: 6 }} />
                          {a.name}
                        </td>
                        <td>
                          <span className={`state-tag ${a.status === 'online' ? 'healthy' : a.status === 'revoked' ? 'down' : ''}`}>{a.status}</span>
                        </td>
                        <td className="mono">{a.hostname ? `${a.hostname} (${a.os_arch})` : 'pending'}</td>
                        <td className="mono">{a.last_seen_at ? a.last_seen_at.slice(0, 19) : 'never'}</td>
                        <td style={{ display: 'flex', gap: 6 }}>
                          <button className="btn-secondary" disabled={switchAgentMut.isPending} onClick={() => switchAgentMut.mutate(a)}>
                            Switch
                          </button>
                          {a.status !== 'revoked' && (
                            <button className="btn-danger" disabled={revokeAgentMut.isPending} onClick={() => revokeAgentMut.mutate(a.id)}>
                              Revoke
                            </button>
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}

      {/* TAB 3: REPORTS & ANALYTICS */}
      {tab === 'reports' && (
        <>
          <div className="dashgrid">
            <section className="panel">
              <div className="panelhead">
                <h2>Team Test Analytics ({filteredReports.length} Reports)</h2>
                <select className="select-input" style={{ width: 'auto', padding: '4px 8px' }} value={reportScenarioFilter} onChange={(e) => setReportScenarioFilter(e.target.value)}>
                  <option value="all">All Scenarios</option>
                  <option value="fc-06-replication-health">FC-06 Diagnostics</option>
                  <option value="fc-05-tx-uncertainty">FC-05 Idempotency</option>
                  <option value="fc-03-network-interruption">FC-03 TCP Cut</option>
                  <option value="fc-04-network-latency">FC-04 Latency</option>
                  <option value="fc-02-planned-switchover">FC-02 Switchover</option>
                </select>
              </div>
              <div style={{ padding: 14, height: 240 }}>
                {chartData.length === 0 ? (
                  <div className="notice">
                    <div>
                      <Activity size={16} />
                      <b>No test reports for this filter</b>
                      <p>Run scenarios in the Scenarios &amp; Jobs tab to populate analytics.</p>
                    </div>
                  </div>
                ) : (
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={chartData}>
                      <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.08)" />
                      <XAxis dataKey="label" stroke="var(--muted)" fontSize={11} />
                      <YAxis stroke="var(--muted)" fontSize={11} />
                      <Tooltip />
                      <Bar dataKey="sizeKB" name="Report Size (KB)" fill="#22c55e" radius={[4, 4, 0, 0]} />
                      <Bar dataKey="rtoMs" name="Measured RTO (ms)" fill="#f43f5e" radius={[4, 4, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                )}
              </div>
            </section>

            <section className="panel">
              <div className="panelhead">
                <h2>Daily D1 Usage &amp; API Requests</h2>
                <span>FREE-TIER SAFEGUARD</span>
              </div>
              <div style={{ padding: 14, height: 240 }}>
                {usageSeries.length === 0 ? (
                  <div className="notice">
                    <div>
                      <b>No daily usage recorded yet</b>
                      <p>Worker requests and estimated D1 row writes appear here automatically.</p>
                    </div>
                  </div>
                ) : (
                  <ResponsiveContainer width="100%" height="100%">
                    <AreaChart data={usageSeries}>
                      <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.08)" />
                      <XAxis dataKey="day" stroke="var(--muted)" fontSize={11} />
                      <YAxis stroke="var(--muted)" fontSize={11} />
                      <Tooltip />
                      <Area type="monotone" dataKey="writes" name="Est. D1 Writes" stroke="#22c55e" fill="rgba(34,197,94,0.18)" />
                      <Area type="monotone" dataKey="requests" name="Worker Requests" stroke="#f43f5e" fill="rgba(244,63,94,0.16)" />
                    </AreaChart>
                  </ResponsiveContainer>
                )}
              </div>
            </section>
          </div>

          <section className="panel">
            <div className="panelhead">
              <h2>Stored Evidence Reports (D1 Bounded)</h2>
              <span>JSON · HTML · JUNIT XML</span>
            </div>
            <div className="table-scroll">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Scenario</th>
                    <th>Outcome</th>
                    <th>Size</th>
                    <th>SHA-256</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredReports.length === 0 ? (
                    <tr>
                      <td colSpan={5}>No reports generated yet.</td>
                    </tr>
                  ) : (
                    filteredReports.map((r) => (
                      <tr key={r.id}>
                        <td className="mono">{r.scenario_id}</td>
                        <td>
                          <span className={`state-tag ${r.outcome === 'passed' ? 'healthy' : 'failed'}`}>{r.outcome}</span>
                        </td>
                        <td className="mono">{(r.size_bytes / 1024).toFixed(1)} KB</td>
                        <td className="mono">{r.checksum_sha256.slice(0, 12)}…</td>
                        <td style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                          <button className="btn-secondary" onClick={() => openInspector(r.job_id, r.id)}>
                            <Database size={12} /> View
                          </button>
                          <a className="btn-secondary" href={cloudClient.reportDownloadUrl(teamId, r.id, 'json')} download={`report-${r.id.slice(0, 8)}.json`}>
                            <Download size={12} /> JSON
                          </a>
                          <a className="btn-secondary" href={cloudClient.reportDownloadUrl(teamId, r.id, 'html')} target="_blank" rel="noreferrer">
                            <Download size={12} /> HTML
                          </a>
                          <a className="btn-secondary" href={cloudClient.reportDownloadUrl(teamId, r.id, 'junit')} download={`report-${r.id.slice(0, 8)}.xml`}>
                            <Download size={12} /> JUnit
                          </a>
                          <button className="btn-danger" onClick={() => deleteReportMut.mutate(r.id)}>
                            <Trash2 size={12} />
                          </button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </section>

          <section className="panel">
            <div className="panelhead">
              <h2>Report Comparison (Regression Check)</h2>
              <span>D1 ARTIFACTS</span>
            </div>
            <div className="topo-wrap form-grid">
              <label className="form-field">
                Baseline Report
                <select className="select-input" value={cmpA} onChange={(e) => setCmpA(e.target.value)}>
                  <option value="">Select baseline...</option>
                  {reports.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.scenario_id} · {r.outcome} ({r.created_at.slice(0, 16)})
                    </option>
                  ))}
                </select>
              </label>
              <label className="form-field">
                Candidate Report
                <select className="select-input" value={cmpB} onChange={(e) => setCmpB(e.target.value)}>
                  <option value="">Select candidate...</option>
                  {reports.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.scenario_id} · {r.outcome} ({r.created_at.slice(0, 16)})
                    </option>
                  ))}
                </select>
              </label>
            </div>
            {compareQuery.data && (
              <div className="topo-wrap">
                <div className="checkrow">
                  <span>RTO Delta</span>
                  <b>{compareQuery.data.delta.rto_ms !== null ? `${compareQuery.data.delta.rto_ms} ms` : 'unavailable'}</b>
                </div>
                <div className="checkrow">
                  <span>Regression Detected</span>
                  <b>{compareQuery.data.delta.regression_detected ? 'YES' : 'No'}</b>
                </div>
              </div>
            )}
          </section>
        </>
      )}

      {/* TAB 4: LIVE TOPOLOGY */}
      {tab === 'topology' && (
        <section className="panel">
          <div className="panelhead">
            <h2>Live Discovered Topology — {activeEnv?.name || 'None'}</h2>
            <span>{activeCaps.has_replica ? 'HA CLUSTER' : 'SINGLE-NODE ENDPOINT'}</span>
          </div>
          <TeamTopologyGraphic env={activeEnv} />
        </section>
      )}

      {/* Shared Live Run & Report Inspector */}
      {(inspectJobId || inspectReportId) && (
        <section ref={inspectorRef} className="panel" style={{ borderColor: 'var(--mint)', marginTop: 16 }}>
          <div className="panelhead">
            <h2>Live Run &amp; Report Inspector</h2>
            <button
              className="btn-secondary"
              onClick={() => {
                setInspectJobId('');
                setInspectReportId('');
              }}
            >
              Close
            </button>
          </div>
          {inspectedJson && (
            <div className="statgrid" style={{ padding: 14 }}>
              <div className="stat">
                <label>Duration</label>
                <strong>{inspectedJson.duration_ms ?? '—'} ms</strong>
                <small className="neutral">
                  <i /> State: {inspectedJson.state || '—'}
                </small>
              </div>
              <div className="stat">
                <label>SQL Verified</label>
                <strong>{inspectedJson.sql_verified ? 'YES' : 'NO'}</strong>
                <small className="neutral">
                  <i /> Cleanup: {inspectedJson.cleanup_status || '—'}
                </small>
              </div>
              <div className="stat">
                <label>Transactions</label>
                <strong>{inspectedJson.transactions?.confirmed_writes ?? 0} ok</strong>
                <small className="neutral">
                  <i /> Duplicates blocked: {inspectedJson.transactions?.duplicate_blocked_count ?? 0} · Mismatch rejected: {inspectedJson.transactions?.payload_mismatch_count ?? 0}
                </small>
              </div>
              <div className="stat">
                <label>Consistency Model</label>
                <strong>{inspectedJson.consistency ? (inspectedJson.consistency.valid ? 'VALID' : 'INVALID') : 'N/A'}</strong>
                <small className="neutral">
                  <i /> {inspectedJson.consistency?.model || 'Read-only diagnostics'}
                </small>
              </div>
            </div>
          )}
          <div className="dashgrid">
            <div className="topo-wrap">
              <b>Execution Event Timeline ({jobDetailQuery.data?.events?.length || 0} events)</b>
              <div className="table-scroll" style={{ marginTop: 8 }}>
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>#</th>
                      <th>Phase</th>
                      <th>Component</th>
                      <th>Message</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(jobDetailQuery.data?.events || []).map((ev) => (
                      <tr key={ev.seq}>
                        <td className="mono">{ev.seq}</td>
                        <td className="mono">{ev.phase}</td>
                        <td className="mono">{ev.component}</td>
                        <td>{ev.message}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
            <div className="topo-wrap">
              <b>Evidence Report JSON</b>
              <pre className="mono" style={{ marginTop: 8, maxHeight: 280, overflow: 'auto', fontSize: 12 }}>
                {inspectedJson
                  ? JSON.stringify(
                      {
                        id: inspectedJson.id,
                        scenario_id: inspectedJson.scenario_id,
                        state: inspectedJson.state,
                        duration_ms: inspectedJson.duration_ms,
                        sql_verified: inspectedJson.sql_verified,
                        cleanup_status: inspectedJson.cleanup_status,
                        transactions: inspectedJson.transactions,
                        consistency: inspectedJson.consistency,
                        checksum_sha256: inspectedJson.checksum_sha256,
                      },
                      null,
                      2
                    )
                  : 'Waiting for report artifact...'}
              </pre>
            </div>
          </div>
        </section>
      )}
    </div>
  );
}
