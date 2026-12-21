import React from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { motion } from 'framer-motion';
import { toast } from 'sonner';
import { Activity, Search, Trash2 } from 'lucide-react';
import { apiClient } from '../api/client';
import { clearSavedReports, listSavedReports, type SavedReportRecord } from '../storage/indexeddb';

export function HistoryPage() {
  const [search, setSearch] = React.useState('');
  const [statusFilter, setStatusFilter] = React.useState('all');
  const [tab, setTab] = React.useState<'server' | 'local'>('server');
  const [localReports, setLocalReports] = React.useState<SavedReportRecord[]>([]);

  const runsQ = useQuery({
    queryKey: ['runs'],
    queryFn: apiClient.listRuns,
    refetchInterval: 8000,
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
            className={tab === 'server' ? 'primary' : 'btn-secondary'}
            onClick={() => setTab('server')}
          >
            Current boot ({serverRuns.length})
          </button>
          <button
            className={tab === 'local' ? 'primary' : 'btn-secondary'}
            onClick={() => setTab('local')}
          >
            Browser-local ({localReports.length})
          </button>
        </div>
      </div>

      {tab === 'server' ? (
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
