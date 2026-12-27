import React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, Play, Plus, Server, Terminal, XCircle } from 'lucide-react';
import { toast } from 'sonner';
import { cloudClient, CLOUD_API_URL } from '../api/cloudClient';

export function EnvironmentsPage() {
  const qc = useQueryClient();
  const teamId = localStorage.getItem('fc_team_id') || '';

  const [envName, setEnvName] = React.useState('');
  const [envClass, setEnvClass] = React.useState<'staging' | 'dev' | 'production'>('staging');
  const [allowDestructive, setAllowDestructive] = React.useState(false);
  const [selectedEnvId, setSelectedEnvId] = React.useState('');
  const [agentName, setAgentName] = React.useState('');
  const [enrollOutput, setEnrollOutput] = React.useState<string | null>(null);
  const [cmpA, setCmpA] = React.useState('');
  const [cmpB, setCmpB] = React.useState('');

  const envsQuery = useQuery({
    queryKey: ['cloud-envs', teamId],
    queryFn: () => cloudClient.listEnvironments(teamId),
    enabled: Boolean(teamId),
  });

  const envs = envsQuery.data?.environments || [];
  const activeEnvId = selectedEnvId || envs[0]?.id || '';

  const agentsQuery = useQuery({
    queryKey: ['cloud-agents', teamId],
    queryFn: () => cloudClient.listAgents(teamId),
    enabled: Boolean(teamId),
  });

  const scenariosQuery = useQuery({
    queryKey: ['cloud-env-scenarios', teamId, activeEnvId],
    queryFn: () => cloudClient.getEnvScenarios(teamId, activeEnvId),
    enabled: Boolean(teamId && activeEnvId),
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
  });

  const compareQuery = useQuery({
    queryKey: ['cloud-compare', teamId, cmpA, cmpB],
    queryFn: () => cloudClient.compareReports(teamId, cmpA, cmpB),
    enabled: Boolean(teamId && cmpA && cmpB && cmpA !== cmpB),
  });

  const createEnvMut = useMutation({
    mutationFn: () =>
      cloudClient.createEnvironment(teamId, {
        name: envName,
        env_class: envClass,
        is_destructive_enabled: envClass !== 'production' && allowDestructive,
      }),
    onSuccess: (e) => {
      setEnvName('');
      setSelectedEnvId(e.id);
      toast.success(`Registered environment "${e.name}"`);
      void qc.invalidateQueries({ queryKey: ['cloud-envs', teamId] });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const createAgentMut = useMutation({
    mutationFn: () => cloudClient.createAgentEnrollment(teamId, activeEnvId, agentName),
    onSuccess: (res) => {
      setAgentName('');
      const agentCloudUrl = CLOUD_API_URL || window.location.origin;
      setEnrollOutput(
        `sudo ./install.sh --binary ./fc-agent-linux-amd64 --cloud ${agentCloudUrl} --code ${res.enrollment_code}`
      );
      toast.success('Agent enrollment code generated (expires in 24h)');
      void qc.invalidateQueries({ queryKey: ['cloud-agents', teamId] });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const submitJobMut = useMutation({
    mutationFn: (scenarioId: string) => cloudClient.createJob(teamId, activeEnvId, scenarioId),
    onSuccess: (job) => {
      toast.success(`Job ${job.id.slice(0, 8)} created (${job.status})`);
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

  return (
    <div className="content">
      <div className="title">
        <div>
          <span className="eyebrow">CUSTOMER INFRASTRUCTURE · NATIVE LINUX AGENT</span>
          <h1>Environments, Agents &amp; Capability Matrix</h1>
          <p>
            Register PostgreSQL environments, install the native <code>fc-agent</code> binary, and run capability-verified tests.
          </p>
        </div>
      </div>

      <div className="dashgrid">
        <section className="panel">
          <div className="panelhead">
            <h2>Register PostgreSQL Environment</h2>
            <span>READ-ONLY DEFAULT</span>
          </div>
          <div className="topo-wrap form-grid">
            <label className="form-field">
              Environment Name
              <input
                value={envName}
                onChange={(e) => setEnvName(e.target.value)}
                placeholder="e.g. pg-ha-staging-eu"
              />
            </label>
            <label className="form-field">
              Class
              <select
                className="select-input"
                value={envClass}
                onChange={(e) => setEnvClass(e.target.value as 'staging' | 'dev' | 'production')}
              >
                <option value="staging">staging</option>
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
                Enable destructive failover tests
              </label>
            )}
            <button
              className="primary"
              disabled={!envName.trim() || createEnvMut.isPending}
              onClick={() => createEnvMut.mutate()}
            >
              <Plus size={14} /> Register Environment
            </button>
          </div>
        </section>

        <section className="panel">
          <div className="panelhead">
            <h2>Pair Native Linux Agent (No Docker)</h2>
            <span>OUTBOUND HTTPS</span>
          </div>
          <div className="topo-wrap form-grid">
            <label className="form-field">
              Target Environment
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
            <label className="form-field">
              Agent Name
              <input
                value={agentName}
                onChange={(e) => setAgentName(e.target.value)}
                placeholder="e.g. db-staging-01"
              />
            </label>
            <button
              className="primary"
              disabled={!activeEnvId || !agentName.trim() || createAgentMut.isPending}
              onClick={() => createAgentMut.mutate()}
            >
              <Terminal size={14} /> Generate Enrollment Code
            </button>
          </div>
          {enrollOutput && (
            <div className="notice" style={{ margin: 14 }}>
              <div>
                <b>Run on your Linux database host:</b>
                <p className="mono">{enrollOutput}</p>
              </div>
            </div>
          )}
        </section>
      </div>

      <section className="panel">
        <div className="panelhead">
          <h2>Connected Agents</h2>
          <span>HEARTBEAT &amp; VERSION</span>
        </div>
        <div className="table-scroll">
          <table className="data-table">
            <thead>
              <tr>
                <th>Name</th>
                <th>Status</th>
                <th>Host / Arch</th>
                <th>Version</th>
                <th>Last Seen</th>
              </tr>
            </thead>
            <tbody>
              {(agentsQuery.data?.agents || []).map((a) => (
                <tr key={a.id}>
                  <td>
                    <Server size={13} style={{ marginRight: 6 }} />
                    {a.name}
                  </td>
                  <td>
                    <span className={`state-tag ${a.status === 'online' ? 'healthy' : ''}`}>{a.status}</span>
                  </td>
                  <td className="mono">{a.hostname ? `${a.hostname} (${a.os_arch})` : 'pending'}</td>
                  <td className="mono">{a.version || '—'}</td>
                  <td className="mono">{a.last_seen_at ? a.last_seen_at.slice(0, 19) : 'never'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {activeEnvId && (
        <section className="panel">
          <div className="panelhead">
            <h2>Scenario Capability Matrix</h2>
            <span>LIVE DISCOVERY GATE</span>
          </div>
          <div className="table-scroll">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Scenario</th>
                  <th>Support Status</th>
                  <th>Action</th>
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
                          Supported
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

      <div className="dashgrid">
        <section className="panel">
          <div className="panelhead">
            <h2>Job Queue &amp; Two-Person Approvals</h2>
            <span>AGENT EXECUTION</span>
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
                {(jobsQuery.data?.jobs || []).slice(0, 12).map((j) => (
                  <tr key={j.id}>
                    <td className="mono">{j.id.slice(0, 8)}</td>
                    <td className="mono">{j.scenario_id}</td>
                    <td>
                      <span className={`state-tag ${j.status === 'passed' ? 'completed' : j.status === 'failed' ? 'failed' : ''}`}>
                        {j.status}
                      </span>
                    </td>
                    <td>
                      {j.status === 'pending_approval' && (
                        <button className="btn-secondary" onClick={() => approveJobMut.mutate(j.id)}>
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
                {(reportsQuery.data?.reports || []).map((r) => (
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
                {(reportsQuery.data?.reports || []).map((r) => (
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
    </div>
  );
}
