import React from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { motion } from 'framer-motion';
import { toast } from 'sonner';
import { Activity, ArrowUpRight, Database, Download, Search, Trash2 } from 'lucide-react';
import { apiClient } from '../api/client';
import { cloudClient } from '../api/cloudClient';
import { clearSavedReports, listSavedReports, type SavedReportRecord } from '../storage/indexeddb';

export function HistoryPage() {
  const teamId = localStorage.getItem('fc_team_id') || '';
  const [search, setSearch] = React.useState('');
  const [statusFilter, setStatusFilter] = React.useState('all');
  const [tab, setTab] = React.useState<'cloud' | 'server' | 'local'>(() =>
    teamId ? 'cloud' : 'server',
  );
  const [localReports, setLocalReports] = React.useState<SavedReportRecord[]>([]);

  const runsQ = useQuery({
    queryKey: ['runs'],
    queryFn: apiClient.listRuns,
    refetchInterval: 8000,
  });

  const cloudJobsQ = useQuery({
    queryKey: ['history-cloud-jobs', teamId],
    queryFn: () => cloudClient.listJobs(teamId),
    enabled: Boolean(teamId) && tab === 'cloud',
    retry: false,
  });
  const cloudReportsQ = useQuery({
    queryKey: ['history-cloud-reports', teamId],
    queryFn: () => cloudClient.listReports(teamId),
    enabled: Boolean(teamId) && tab === 'cloud',
    retry: false,
  });

  const cloudReportsByJob = React.useMemo(() => {
    const map = new Map<string, NonNullable<typeof cloudReportsQ.data>['reports'][number]>();
    for (const r of cloudReportsQ.data?.reports || []) {
      map.set(r.job_id, r);
    }
    return map;
  }, [cloudReportsQ.data]);

  const cloudJobs = cloudJobsQ.data?.jobs || [];
  const filteredCloud = cloudJobs.filter((j) => {
    if (statusFilter !== 'all' && j.status !== statusFilter) return false;
    if (
      search &&
      !j.id.toLowerCase().includes(search.toLowerCase()) &&
      !j.scenario_id.toLowerCase().includes(search.toLowerCase())
    ) {
      return false;
    }
    return true;
  });

  const refreshLocal = React.useCallback(async () => {
    setLocalReports(await listSavedReports());
  }, []);

  React.useEffect(() => {
    refreshLocal();
  }, [refreshLocal]);

  const serverRuns = runsQ.data?.runs || [];
  const filteredServer = serverRuns.filter((r) => {
    if (statusFilter !== 'all' && r.state !== statusFilter) return false;
    if (
      search &&
      !r.id.toLowerCase().includes(search.toLowerCase()) &&
      !r.scenario_code.toLowerCase().includes(search.toLowerCase()) &&
      !r.scenario_title.toLowerCase().includes(search.toLowerCase())
    ) {
      return false;
    }
    return true;
  });

  const handleClearLocal = async () => {
    await clearSavedReports();
    await refreshLocal();
    toast.success('Cleared browser-local saved reports');
  };

  return (
    <motion.div
      className="content"
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.18 }}
    >
      <div className="title">
        <div>
          <div className="eyebrow">EXECUTION LOGS</div>
          <h1>Run history</h1>
          <p>
            Server history is volatile and scoped to the current backend boot. Saved reports are
            stored locally in your browser&apos;s IndexedDB.
          </p>
        </div>
        <div className="tab-group">
          <button
            className={tab === 'cloud' ? 'primary' : 'btn-secondary'}
            onClick={() => setTab('cloud')}
          >
            Cloud Team ({cloudJobs.length})
          </button>
          <button
            className={tab === 'server' ? 'primary' : 'btn-secondary'}
            onClick={() => setTab('server')}
          >
            Public Lab Boot ({serverRuns.length})
          </button>
          <button
            className={tab === 'local' ? 'primary' : 'btn-secondary'}
            onClick={() => setTab('local')}
          >
            Browser-local ({localReports.length})
          </button>
        </div>
      </div>

      {tab === 'cloud' ? (
        !teamId ? (
          <section className="panel" style={{ padding: 28 }}>
            <div className="tableempty" style={{ minHeight: 200 }}>
              <div className="emptyicon">
                <Database size={20} />
              </div>
              <b>Sign in to view Cloud Team run history</b>
              <span>
                Select or create a team in Team &amp; Access, or switch to Public Lab Boot above.
              </span>
              <Link className="primary" to="/teams">
                Open Team &amp; Access <ArrowUpRight size={14} />
              </Link>
            </div>
          </section>
        ) : (
          <section className="panel">
            <div className="panelhead">
              <h2>Cloud team jobs &amp; D1 reports</h2>
              <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
                <div className="search-box">
                  <Search size={13} />
                  <input
                    placeholder="Search job or scenario..."
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                  />
                </div>
                <select
                  className="select-input"
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value)}
                >
                  <option value="all">All states</option>
                  <option value="passed">Passed</option>
                  <option value="failed">Failed</option>
                  <option value="running">Running</option>
                  <option value="queued">Queued</option>
                  <option value="cancelled">Cancelled</option>
                </select>
              </div>
            </div>
            {filteredCloud.length === 0 ? (
              <div className="tableempty">
                <div className="emptyicon">
                  <Activity size={20} />
                </div>
                <b>No matching cloud jobs</b>
                <span>Run scenarios from Team Environments to create persisted D1 reports.</span>
                <Link to="/environments">Open Team Environments</Link>
              </div>
            ) : (
              <div className="table-scroll">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Job ID</th>
                      <th>Scenario</th>
                      <th>Status</th>
                      <th>Outcome</th>
                      <th>RTO</th>
                      <th>Created</th>
                      <th>Downloads</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredCloud.map((j) => {
                      const rep = cloudReportsByJob.get(j.id);
                      return (
                        <tr key={j.id}>
                          <td className="mono">{j.id.slice(0, 8)}</td>
                          <td>
                            <strong>{j.scenario_id}</strong>
                          </td>
                          <td>
                            <span className={`state-tag ${j.status}`}>{j.status}</span>
                          </td>
                          <td>
                            {rep ? (
                              <span className={`state-tag ${rep.outcome}`}>{rep.outcome}</span>
                            ) : (
                              '—'
                            )}
                          </td>
                          <td className="mono">
                            {rep?.rto_ms != null ? `${rep.rto_ms} ms` : '—'}
                          </td>
                          <td className="mono">{new Date(j.created_at).toLocaleString()}</td>
                          <td>
                            {rep ? (
                              <div style={{ display: 'flex', gap: 8 }}>
                                <a
                                  className="mono-link"
                                  href={cloudClient.reportDownloadUrl(teamId, rep.id, 'json')}
                                  target="_blank"
                                  rel="noreferrer"
                                >
                                  <Download size={12} style={{ display: 'inline' }} /> JSON
                                </a>
                                <a
                                  className="mono-link"
                                  href={cloudClient.reportDownloadUrl(teamId, rep.id, 'html')}
                                  target="_blank"
                                  rel="noreferrer"
                                >
                                  HTML
                                </a>
                                <a
                                  className="mono-link"
                                  href={cloudClient.reportDownloadUrl(teamId, rep.id, 'junit')}
                                  target="_blank"
                                  rel="noreferrer"
                                >
                                  JUnit
                                </a>
                              </div>
                            ) : (
                              <Link to="/environments" className="mono-link">
                                Inspect
                              </Link>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        )
      ) : tab === 'server' ? (
        <section className="panel">
          <div className="panelhead">
            <h2>Server boot runs ({runsQ.data?.boot_id?.slice(0, 8) || 'offline'})</h2>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <div className="search-box">
                <Search size={13} />
                <input
                  placeholder="Search ID or scenario..."
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
              </div>
              <select
                className="select-input"
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
                aria-label="Filter by status"
              >
                <option value="all">All states</option>
                <option value="completed">Completed</option>
                <option value="failed">Failed</option>
                <option value="cancelled">Cancelled</option>
              </select>
            </div>
          </div>

          {filteredServer.length === 0 ? (
            <div className="tableempty">
              <div className="emptyicon">
                <Activity size={20} />
              </div>
              <b>No matching runs in this boot</b>
              <span>Run a scenario in the playground or switch to Browser-local saved reports.</span>
            </div>
          ) : (
            <div className="table-scroll">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Run ID</th>
                    <th>Scenario</th>
                    <th>State</th>
                    <th>Duration</th>
                    <th>Recovery</th>
                    <th>Transition</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredServer.map((r) => (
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
                      <td className="mono">{r.duration_ms} ms</td>
                      <td className="mono">
                        {r.recovery_duration_ms > 0 ? `${r.recovery_duration_ms} ms` : '—'}
                      </td>
                      <td className="mono">
                        {r.original_leader || '—'} → {r.promoted_leader || r.original_leader || '—'}
                      </td>
                      <td>
                        <Link to={`/reports/${r.id}`} className="mono-link">
                          Report
                        </Link>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      ) : (
        <section className="panel">
          <div className="panelhead">
            <h2>Browser-local saved reports (IndexedDB)</h2>
            {localReports.length > 0 && (
              <button className="btn-secondary" onClick={handleClearLocal}>
                <Trash2 size={13} /> Clear local
              </button>
            )}
          </div>
          {localReports.length === 0 ? (
            <div className="tableempty">
              <div className="emptyicon">
                <Activity size={20} />
              </div>
              <b>No browser-local reports saved</b>
              <span>After a test completes, click &ldquo;Save to browser&rdquo; on the run page.</span>
            </div>
          ) : (
            <div className="table-scroll">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Run ID</th>
                    <th>Scenario</th>
                    <th>Saved at</th>
                    <th>Recovery</th>
                    <th>Report</th>
                  </tr>
                </thead>
                <tbody>
                  {localReports.map((rec) => (
                    <tr key={rec.id}>
                      <td className="mono">{rec.id.slice(0, 8)}</td>
                      <td>
                        <strong>{rec.run.scenario_code}</strong> · {rec.run.scenario_title}
                      </td>
                      <td className="mono">{new Date(rec.saved_at).toLocaleString()}</td>
                      <td className="mono">{rec.run.recovery_duration_ms} ms</td>
                      <td>
                        <Link to={`/reports/${rec.id}`} className="mono-link">
                          Open local report
                        </Link>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}
    </motion.div>
  );
}
