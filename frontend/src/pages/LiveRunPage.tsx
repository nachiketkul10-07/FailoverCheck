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

  const uncertainTraces = (run.operation_traces || []).filter(
    (op) => op.original_outcome === 'uncertain' || op.duplicate_prevented || op.payload_mismatch_rejected
  );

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
          <label>App RTO &amp; Availability</label>
          <strong>{run.recovery_duration_ms > 0 ? `${run.recovery_duration_ms} ms` : '—'}</strong>
          <small className={run.sql_verified ? 'green' : 'neutral'}>
            <i />{' '}
            {run.rto
              ? `Avail ${run.rto.availability_pct.toFixed(1)}% · :${run.haproxy_routed_port}`
              : run.sql_verified
              ? `SQL verified on :${run.haproxy_routed_port}`
              : 'Awaiting verification'}
          </small>
        </div>

        <div className="stat">
          <label>Workload &amp; RPO</label>
          <strong>
            {run.transactions.confirmed_writes} ok / {run.failed_requests} fail
          </strong>
          <small className="neutral">
            <i /> Uncertain: {run.transactions.uncertain_outcomes} · Ack lost:{' '}
            {run.rpo?.acknowledged_writes_lost ?? 0} · Dup blocked:{' '}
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

      {run.invariants && run.invariants.length > 0 && (
        <section className="panel">
          <div className="panelhead">
            <h2>Machine-checked safety invariants &amp; consistency</h2>
            <span>
              {run.consistency
                ? `${run.consistency.model}: ${run.consistency.valid ? 'VALID' : 'VIOLATION'} (${run.consistency.checked_ops} ops)`
                : ''}
            </span>
          </div>
          <div className="table-scroll">
            <table className="data-table">
              <thead>
                <tr>
                  <th>ID</th>
                  <th>Invariant</th>
                  <th>Result</th>
                  <th>Evidence</th>
                </tr>
              </thead>
              <tbody>
                {run.invariants.map((inv) => (
                  <tr key={inv.id}>
                    <td className="mono">{inv.id}</td>
                    <td>{inv.name}</td>
                    <td>
                      <span className={`state-tag ${inv.passed ? 'completed' : 'failed'}`}>
                        {inv.passed ? 'PASS' : 'FAIL'}
                      </span>
                    </td>
                    <td>{inv.evidence}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {uncertainTraces.length > 0 && (
        <section className="panel">
          <div className="panelhead">
            <h2>Transaction reconciliation timeline (uncertain &amp; duplicate checks)</h2>
            <span>{uncertainTraces.length} OPERATIONS</span>
          </div>
          <div className="table-scroll">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Operation ID</th>
                  <th>Client</th>
                  <th>Phase</th>
                  <th>Original</th>
                  <th>Reconciled</th>
                  <th>DB Present</th>
                  <th>Dup / Mismatch</th>
                </tr>
              </thead>
              <tbody>
                {uncertainTraces.slice(0, 25).map((op) => (
                  <tr key={op.operation_id}>
                    <td className="mono">{op.operation_id.slice(0, 8)}</td>
                    <td className="mono">{op.client_id}</td>
                    <td>
                      <span className={`state-tag ${op.phase}`}>{op.phase}</span>
                    </td>
                    <td className="mono">{op.original_outcome}</td>
                    <td className="mono">{op.reconciled_outcome}</td>
                    <td>{op.final_db_present ? 'Yes' : 'No'}</td>
                    <td className="mono">
                      {op.duplicate_prevented ? 'dup-blocked ' : ''}
                      {op.payload_mismatch_rejected ? 'hash-checked' : ''}
                      {!op.duplicate_prevented && !op.payload_mismatch_rejected ? '—' : ''}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      <section className="panel">
        <div className="panelhead">
          <h2>Structured event timeline</h2>
          <span>{run.events.length} EVENTS</span>
        </div>
        <div className="table-scroll">
          <table className="data-table">
            <thead>
              <tr>
                <th>#</th>
                <th>Local time</th>
                <th>Elapsed</th>
                <th>Phase</th>
                <th>Component</th>
                <th>Event</th>
                <th>Message</th>
              </tr>
            </thead>
            <tbody>
              {run.events.map((ev) => (
                <tr key={`${ev.run_id}-${ev.sequence}`}>
                  <td className="mono">{ev.sequence}</td>
                  <td className="mono">{new Date(ev.timestamp).toLocaleTimeString()}</td>
                  <td className="mono">{ev.elapsed_ms ?? 0} ms</td>
                  <td>
                    <span className={`state-tag ${ev.phase}`}>{ev.phase}</span>
                  </td>
                  <td className="mono">{ev.component || '—'}</td>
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
