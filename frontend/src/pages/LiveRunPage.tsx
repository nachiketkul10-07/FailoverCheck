import React from 'react';
import { Link, useParams } from 'react-router-dom';
import { useMutation, useQuery } from '@tanstack/react-query';
import { motion } from 'framer-motion';
import { toast } from 'sonner';
import { Bookmark, Download, FileText, OctagonX } from 'lucide-react';
import { apiClient } from '../api/client';
import { saveReportLocally } from '../storage/indexeddb';

const TERMINAL_STATES = new Set(['completed', 'failed', 'cancelled']);

export function LiveRunPage() {
  const { runId = '' } = useParams();
  const runQ = useQuery({
    queryKey: ['run', runId],
    queryFn: () => apiClient.getRun(runId),
    enabled: Boolean(runId),
    refetchInterval: (q) => {
      const st = q.state.data?.state;
      return st && TERMINAL_STATES.has(st) ? false : 1000;
    },
  });

  const cancelMut = useMutation({
    mutationFn: () => apiClient.cancelRun(runId),
    onSuccess: () => toast.info('Cancellation requested'),
    onError: (e) => toast.error(e instanceof Error ? e.message : 'Cancel failed'),
  });

  const run = runQ.data;
  const isTerminal = run ? TERMINAL_STATES.has(run.state) : false;

  const handleSaveLocal = async () => {
    if (!run) return;
    await saveReportLocally(run);
    toast.success('Saved report to browser-local IndexedDB');
  };

  if (runQ.isLoading) {
    return (
      <div className="content">
        <div className="panel" style={{ padding: 24 }}>
          Loading live run {runId.slice(0, 8)}...
        </div>
      </div>
    );
  }

  if (runQ.isError || !run) {
    return (
      <div className="content">
        <div className="notice">
          <div>
            <b>Run not found or backend restarted</b>
            <p>
              Server run history is volatile per boot. Check browser-local saved reports in Run
              History if you saved this run earlier.
            </p>
          </div>
          <Link className="btn-secondary" to="/history">
            Run history
          </Link>
        </div>
      </div>
    );
  }

  return (
    <motion.div
      className="content"
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.18 }}
    >
      <div className="title">
        <div>
          <div className="eyebrow">
            LIVE EXECUTION · {run.scenario_code} · RUN {run.id.slice(0, 8)}
          </div>
          <h1>{run.scenario_title}</h1>
          <p>
            Started {new Date(run.started_at).toLocaleTimeString()} · State:{' '}
            <strong className="mono">{run.state.toUpperCase()}</strong>
          </p>
        </div>

        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {!isTerminal && (
            <button
              className="btn-danger"
              onClick={() => cancelMut.mutate()}
              disabled={cancelMut.isPending}
            >
              <OctagonX size={14} /> Cancel
            </button>
          )}
          {isTerminal && (
            <>
              <button className="btn-secondary" onClick={handleSaveLocal}>
                <Bookmark size={14} /> Save to browser
              </button>
              <a className="btn-secondary" href={apiClient.reportUrl(run.id, 'json')} download>
                <Download size={14} /> JSON
              </a>
              <Link className="primary" to={`/reports/${run.id}`}>
                <FileText size={14} /> Full report
              </Link>
            </>
          )}
        </div>
      </div>

      {run.error && (
        <div className="caution">
          <b>Run error</b>
          <p>{run.error}</p>
        </div>
      )}

      <div className="statgrid">
        <div className="stat">
          <label>Role transition</label>
          <strong>
            {run.original_leader || '—'} → {run.promoted_leader || run.original_leader || '—'}
          </strong>
          <small className="neutral">
            <i /> {run.election_duration_ms > 0 ? `Election ${run.election_duration_ms} ms` : 'Observed from Patroni'}
          </small>
        </div>

        <div className="stat">
          <label>Recovery time</label>
          <strong>{run.recovery_duration_ms > 0 ? `${run.recovery_duration_ms} ms` : '—'}</strong>
          <small className={run.sql_verified ? 'green' : 'neutral'}>
            <i /> {run.sql_verified ? `SQL verified on :${run.haproxy_routed_port}` : 'Awaiting verification'}
          </small>
        </div>

        <div className="stat">
          <label>Workload writes</label>
          <strong>
            {run.transactions.confirmed_writes} ok / {run.failed_requests} fail
          </strong>
          <small className="neutral">
            <i /> Uncertain: {run.transactions.uncertain_outcomes} · Dup blocked:{' '}
            {run.transactions.duplicate_blocked_count}
          </small>
        </div>

        <div className="stat">
          <label>Latency (P50 / P95 / P99)</label>
          <strong>
            {run.total_requests > 0
              ? `${run.p50_latency_ms} / ${run.p95_latency_ms} / ${run.p99_latency_ms} ms`
              : '—'}
          </strong>
          <small className="neutral">
            <i /> Cleanup: {run.cleanup_status}
          </small>
        </div>
      </div>

      <section className="panel">
        <div className="panelhead">
          <h2>Backend event timeline</h2>
          <span>{run.events.length} EVENTS</span>
        </div>
        <div className="table-scroll">
          <table className="data-table">
            <thead>
              <tr>
                <th>#</th>
                <th>Local time</th>
                <th>Phase</th>
                <th>Event</th>
                <th>Message</th>
              </tr>
            </thead>
            <tbody>
              {run.events.map((ev) => (
                <tr key={`${ev.run_id}-${ev.sequence}`}>
                  <td className="mono">{ev.sequence}</td>
                  <td className="mono">{new Date(ev.timestamp).toLocaleTimeString()}</td>
                  <td>
                    <span className={`state-tag ${ev.phase}`}>{ev.phase}</span>
                  </td>
                  <td className="mono">{ev.type}</td>
                  <td>{ev.message}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </motion.div>
  );
}
