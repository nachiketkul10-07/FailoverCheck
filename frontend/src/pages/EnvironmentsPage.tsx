import React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Activity,
  CheckCircle2,
  Copy,
  Database,
  Download,
  Eye,
  Play,
  Plus,
  Server,
  Terminal,
  Trash2,
  XCircle,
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
import { toast } from 'sonner';
import { cloudClient, CLOUD_API_URL } from '../api/cloudClient';

function parseJSONSafe<T>(raw: string | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function EnvironmentsPage() {
  const qc = useQueryClient();
  const teamId = localStorage.getItem('fc_team_id') || '';

  const [envName, setEnvName] = React.useState('');
  const [envClass, setEnvClass] = React.useState<'staging' | 'dev' | 'production'>('staging');
  const [allowDestructive, setAllowDestructive] = React.useState(false);
  const [selectedEnvId, setSelectedEnvId] = React.useState('');
  const [agentName, setAgentName] = React.useState('');
  const [arch, setArch] = React.useState<'amd64' | 'arm64'>('amd64');
  const [enrollCode, setEnrollCode] = React.useState<string | null>(null);
  const [enrolledEnvName, setEnrolledEnvName] = React.useState<string>('');
  const [inspectJobId, setInspectJobId] = React.useState<string>('');
  const [inspectReportId, setInspectReportId] = React.useState<string>('');
  const [cmpA, setCmpA] = React.useState('');
  const [cmpB, setCmpB] = React.useState('');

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

  const reportJsonQuery = useQuery({
    queryKey: ['cloud-report-json', teamId, inspectReportId],
    queryFn: () => cloudClient.getReportJson(teamId, inspectReportId),
    enabled: Boolean(teamId && inspectReportId),
  });

  const compareQuery = useQuery({
    queryKey: ['cloud-compare', teamId, cmpA, cmpB],
    queryFn: () => cloudClient.compareReports(teamId, cmpA, cmpB),
    enabled: Boolean(teamId && cmpA && cmpB && cmpA !== cmpB),
  });

  // 1-Click: Register Environment + Generate Agent Enrollment Code together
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
      toast.success(`Environment "${env.name}" created & agent token ready!`);
      void qc.invalidateQueries({ queryKey: ['cloud-envs', teamId] });
      void qc.invalidateQueries({ queryKey: ['cloud-agents', teamId] });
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
      toast.success('Agent enrollment code generated (expires in 24h)');
      void qc.invalidateQueries({ queryKey: ['cloud-agents', teamId] });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const submitJobMut = useMutation({
    mutationFn: (scenarioId: string) => cloudClient.createJob(teamId, activeEnvId, scenarioId),
    onSuccess: (job) => {
      setInspectJobId(job.id);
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
        </div>
      </div>
    );
  }

  const agents = agentsQuery.data?.agents || [];
  const jobs = jobsQuery.data?.jobs || [];
  const reports = reportsQuery.data?.reports || [];
  const onlineAgents = agents.filter((a) => a.status === 'online').length;
  const completedJobs = jobs.filter((j) => ['passed', 'failed'].includes(j.status));
  const passedJobs = jobs.filter((j) => j.status === 'passed').length;
  const passRate = completedJobs.length > 0 ? ((passedJobs / completedJobs.length) * 100).toFixed(1) : '—';

  const activeCaps = parseJSONSafe<{ postgres_connected?: boolean; pg_version?: string; has_replica?: boolean }>(
    activeEnv?.capabilities_json,
    {}
  );
  const activeTopo = parseJSONSafe<{ writer?: { role?: string; server_port?: number }; replication?: { streaming_replicas?: number } }>(
    activeEnv?.discovered_topology_json,
    {}
  );

  const cloudUrl = CLOUD_API_URL || window.location.origin;
  const installCmd = enrollCode
    ? `curl -fsSL https://raw.githubusercontent.com/nachiketkul10-07/FailoverCheck/main/packaging/systemd/install.sh | sudo FC_CLOUD_URL="${cloudUrl}" FC_ENROLL_CODE="${enrollCode}" FC_ARCH="${arch}" bash`
    : '';

  const chartData = [...reports]
    .slice(0, 12)
    .reverse()
    .map((r) => ({
      label: `${r.scenario_id.slice(0, 5).toUpperCase()} (${r.id.slice(0, 4)})`,
      rtoMs: r.rto_ms ?? 0,
      sizeKB: Math.round((r.size_bytes / 1024) * 10) / 10,
      outcome: r.outcome,
    }));

  const usage = usageQuery.data;
  const todayWrites = usage?.daily_counters?.[0]?.d1_writes ?? 0;

  return (
    <div className="content">
      <div className="title">
        <div>
          <span className="eyebrow">CLOUD CONTROL PLANE · ANALYTICS &amp; ONBOARDING</span>
          <h1>Team Dashboard, Agents &amp; Reports</h1>
          <p>
            Connect your PostgreSQL cluster in one click, run capability-verified tests, and inspect live D1 evidence reports &amp; analytics.
          </p>
        </div>
      </div>

      {/* Top KPI Summary */}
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
          <small className="neutral">
            <i /> {reports.length} stored D1 reports
          </small>
        </div>
        <div className="stat">
          <label>Agents &amp; PostgreSQL</label>
          <strong>{onlineAgents} online</strong>
          <small className="neutral">
            <i /> {activeCaps.postgres_connected ? `PG ${activeCaps.pg_version || 'connected'}` : 'Waiting for PG probe'}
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

      {/* 1-Click Connect Database + Guided Agent Setup */}
      <div className="dashgrid">
        <section className="panel">
          <div className="panelhead">
            <h2>1-Click Connect Database &amp; Agent</h2>
            <span>INSTANT SETUP</span>
          </div>
          <div className="topo-wrap form-grid">
            <label className="form-field">
              Database / Environment Name
              <input
                value={envName}
                onChange={(e) => setEnvName(e.target.value)}
                placeholder="e.g. my-app-staging-pg"
              />
            </label>
            <label className="form-field">
              Environment Class
              <select
                className="select-input"
                value={envClass}
                onChange={(e) => setEnvClass(e.target.value as 'staging' | 'dev' | 'production')}
              >
                <option value="staging">staging (recommended)</option>
                <option value="dev">dev</option>
                <option value="production">production (read-only locked)</option>
              </select>
            </label>
            {envClass !== 'production' && (
              <label className="form-field" style={{ flexDirection: 'row', alignItems: 'center' }}>
                <input
                  type="checkbox"
                  checked={allowDestructive}
                  onChange={(e) => setAllowDestructive(e.target.checked)}
                />
                Enable destructive failover tests (requires Patroni/adapter)
              </label>
            )}
            <button
              className="primary"
              disabled={!envName.trim() || oneClickConnectMut.isPending}
              onClick={() => oneClickConnectMut.mutate()}
            >
              <Plus size={14} /> Connect Database &amp; Get Install Link
            </button>
          </div>
        </section>

        <section className="panel">
          <div className="panelhead">
            <h2>Active Environment &amp; Agent Pairing</h2>
            <span>OUTBOUND HTTPS</span>
          </div>
          <div className="topo-wrap form-grid">
            <label className="form-field">
              Selected Environment
              <select
                className="select-input"
                value={activeEnvId}
                onChange={(e) => setSelectedEnvId(e.target.value)}
              >
                {envs.map((e) => (
                  <option key={e.id} value={e.id}>
                    {e.name} ({e.env_class})
                  </option>
                ))}
              </select>
            </label>
            <div className="checkrow">
              <span>PostgreSQL Discovery</span>
              <b>
                {activeCaps.postgres_connected
                  ? `Connected · PG ${activeCaps.pg_version || ''} · ${activeTopo.writer?.role || 'primary'} (port ${activeTopo.writer?.server_port || 5432})`
                  : 'Not connected yet'}
              </b>
            </div>
            <label className="form-field">
              New Agent Name (optional)
              <input
                value={agentName}
                onChange={(e) => setAgentName(e.target.value)}
                placeholder={activeEnv ? `${activeEnv.name}-agent` : 'db-agent-01'}
              />
            </label>
            <button
              className="btn-secondary"
              disabled={!activeEnvId || createAgentMut.isPending}
              onClick={() => createAgentMut.mutate()}
            >
              <Terminal size={14} /> Generate Install Command for Selected Env
            </button>
          </div>
        </section>
      </div>

      {/* Guided 3-Step Agent Setup Card */}
      {enrollCode && (
        <section className="panel" style={{ borderColor: 'var(--accent)' }}>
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
                <code className="mono" style={{ flex: 1, padding: 10, background: 'var(--surface-2)', borderRadius: 6, overflowX: 'auto' }}>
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
                Run <code>sudo systemctl enable --now fc-agent</code>. Within 5–30 seconds, your agent appears <b>online</b> below and unlocks supported tests automatically.
              </p>
            </div>
          </div>
        </section>
      )}

      {/* Connected Agents & Scenario Matrix */}
      <div className="dashgrid">
        <section className="panel">
          <div className="panelhead">
            <h2>Connected Agents</h2>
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
                </tr>
              </thead>
              <tbody>
                {agents.length === 0 ? (
                  <tr>
                    <td colSpan={4}>No agents paired yet. Use 1-Click Connect above.</td>
                  </tr>
                ) : (
                  agents.map((a) => (
                    <tr key={a.id}>
                      <td>
                        <Server size={13} style={{ marginRight: 6 }} />
                        {a.name}
                      </td>
                      <td>
                        <span className={`state-tag ${a.status === 'online' ? 'healthy' : ''}`}>{a.status}</span>
                      </td>
                      <td className="mono">{a.hostname ? `${a.hostname} (${a.os_arch})` : 'pending'}</td>
                      <td className="mono">{a.last_seen_at ? a.last_seen_at.slice(0, 19) : 'never'}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>

        {activeEnvId && (
          <section className="panel">
            <div className="panelhead">
              <h2>Scenario Capability Matrix</h2>
              <span>{activeCaps.has_replica ? 'HA CLUSTER' : 'SINGLE-NODE SAFE MODE'}</span>
            </div>
            <div className="table-scroll">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Scenario</th>
                    <th>Status</th>
                    <th>Run</th>
                  </tr>
                </thead>
                <tbody>
                  {(scenariosQuery.data?.scenarios || []).map((s) => (
                    <tr key={s.id}>
                      <td>
                        <b>{s.code}</b> · {s.title}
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
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        )}
      </div>

      {/* Team Analytics Chart + Job Queue */}
      <div className="dashgrid">
        <section className="panel">
          <div className="panelhead">
            <h2>Team Test Analytics</h2>
            <span>{reports.length} EVIDENCE REPORTS</span>
          </div>
          <div style={{ padding: 14, height: 260 }}>
            {chartData.length === 0 ? (
              <div className="notice">
                <div>
                  <Activity size={16} />
                  <b>No test reports yet</b>
                  <p>Run FC-06 or FC-05 above to populate live analytics and downloadable D1 reports.</p>
                </div>
              </div>
            ) : (
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={chartData}>
                  <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.08)" />
                  <XAxis dataKey="label" stroke="var(--muted)" fontSize={11} />
                  <YAxis stroke="var(--muted)" fontSize={11} />
                  <Tooltip />
                  <Bar dataKey="sizeKB" name="Report Size (KB)" fill="#34d399" radius={[4, 4, 0, 0]} />
                  <Bar dataKey="rtoMs" name="Measured RTO (ms)" fill="#38bdf8" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            )}
          </div>
        </section>

        <section className="panel">
          <div className="panelhead">
            <h2>Job Queue &amp; Live Progress</h2>
            <span>CLICK INSPECT FOR TIMELINE</span>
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
                {jobs.slice(0, 12).map((j) => (
                  <tr key={j.id}>
                    <td className="mono">{j.id.slice(0, 8)}</td>
                    <td className="mono">{j.scenario_id}</td>
                    <td>
                      <span className={`state-tag ${j.status === 'passed' ? 'healthy' : j.status === 'failed' ? 'failed' : ''}`}>
                        {j.status}
                      </span>
                    </td>
                    <td>
                      <button className="btn-secondary" onClick={() => setInspectJobId(j.id)}>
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

      {/* Evidence Reports Table (View + Download JSON/HTML/JUnit + Delete) */}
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
                <th>Created</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {reports.length === 0 ? (
                <tr>
                  <td colSpan={6}>No reports generated yet.</td>
                </tr>
              ) : (
                reports.map((r) => (
                  <tr key={r.id}>
                    <td className="mono">{r.scenario_id}</td>
                    <td>
                      <span className={`state-tag ${r.outcome === 'passed' ? 'healthy' : ''}`}>{r.outcome}</span>
                    </td>
                    <td className="mono">{(r.size_bytes / 1024).toFixed(1)} KB</td>
                    <td className="mono">{r.checksum_sha256.slice(0, 12)}…</td>
                    <td className="mono">{r.created_at.slice(0, 19)}</td>
                    <td style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                      <button
                        className="btn-secondary"
                        onClick={() => {
                          setInspectReportId(r.id);
                          setInspectJobId(r.job_id);
                        }}
                      >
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

      {/* Interactive Job Timeline & Report Inspector */}
      {(inspectJobId || inspectReportId) && (
        <section className="panel">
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
              <b>Evidence Report Summary</b>
              <pre className="mono" style={{ marginTop: 8, maxHeight: 280, overflow: 'auto', fontSize: 12 }}>
                {reportJsonQuery.data
                  ? JSON.stringify(
                      {
                        id: reportJsonQuery.data.id,
                        scenario_id: reportJsonQuery.data.scenario_id,
                        state: reportJsonQuery.data.state,
                        duration_ms: reportJsonQuery.data.duration_ms,
                        sql_verified: reportJsonQuery.data.sql_verified,
                        cleanup_status: reportJsonQuery.data.cleanup_status,
                        transactions: reportJsonQuery.data.transactions,
                        consistency: reportJsonQuery.data.consistency,
                        checksum_sha256: reportJsonQuery.data.checksum_sha256,
                      },
                      null,
                      2
                    )
                  : 'Select "View" on a report to inspect full JSON evidence.'}
              </pre>
            </div>
          </div>
        </section>
      )}

      {/* Report Comparison */}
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
    </div>
  );
}
