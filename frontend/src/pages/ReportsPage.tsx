import React from 'react';
import { useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { motion } from 'framer-motion';
import { Download, Printer } from 'lucide-react';
import { apiClient } from '../api/client';
import type { TestRun } from '../api/types';
import { getSavedReport } from '../storage/indexeddb';

export function ReportsPage() {
  const { runId = '' } = useParams();
  const [localRun, setLocalRun] = React.useState<TestRun | null>(null);

  const runQ = useQuery({
    queryKey: ['report-run', runId],
    queryFn: () => apiClient.getRun(runId),
    enabled: Boolean(runId),
    retry: false,
  });

  React.useEffect(() => {
    if (runQ.isError && runId) {
      getSavedReport(runId).then((rec) => {
        if (rec) setLocalRun(rec.run);
      });
    }
  }, [runQ.isError, runId]);

  const run = runQ.data || localRun;

  if (runQ.isLoading && !localRun) {
    return (
      <div className="content">
        <div className="panel" style={{ padding: 24 }}>
          Loading report {runId.slice(0, 8)}...
        </div>
      </div>
    );
  }

  if (!run) {
    return (
      <div className="content">
        <div className="notice">
          <div>
            <b>Report unavailable</b>
            <p>This run ID was not found in the active server boot or browser-local IndexedDB.</p>
          </div>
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
            EVIDENCE REPORT · {run.scenario_code} {localRun && !runQ.data ? '· BROWSER-LOCAL' : ''}
          </div>
          <h1>{run.scenario_title}</h1>
          <p className="mono">
            Run {run.id} · Boot {run.boot_id} · State: {run.state}
            {run.schema_version ? ` · Schema v${run.schema_version}` : ''}
            {run.checksum_sha256 ? ` · SHA-256: ${run.checksum_sha256.slice(0, 16)}…` : ''}
          </p>
        </div>

        <div className="no-print" style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {runQ.data && (
            <>
              <a className="btn-secondary" href={apiClient.reportUrl(run.id, 'json')} download>
                <Download size={14} /> JSON
              </a>
              <a className="btn-secondary" href={apiClient.reportUrl(run.id, 'html')} download>
                <Download size={14} /> HTML
              </a>
              <a className="btn-secondary" href={apiClient.reportUrl(run.id, 'junit')} download>
                <Download size={14} /> JUnit XML
              </a>
            </>
          )}
          <button className="primary" onClick={() => window.print()}>
            <Printer size={14} /> Print
          </button>
        </div>
      </div>

      <div className="statgrid">
        <div className="stat">
          <label>Leader transition</label>
          <strong>
            {run.original_leader || '—'} → {run.promoted_leader || run.original_leader || '—'}
          </strong>
          <small className="neutral">
            <i /> Election: {run.election_duration_ms} ms
          </small>
        </div>
        <div className="stat">
          <label>Recovery duration</label>
          <strong>{run.recovery_duration_ms} ms</strong>
          <small className={run.sql_verified ? 'green' : 'red'}>
            <i /> SQL verified: {String(run.sql_verified)} (:{run.haproxy_routed_port || '—'})
          </small>
        </div>
        <div className="stat">
          <label>Transactions</label>
          <strong>
            {run.transactions.confirmed_writes} / {run.transactions.attempted_writes}
          </strong>
          <small className="neutral">
            <i /> Uncertain committed: {run.transactions.uncertain_committed} · Dup blocked:{' '}
            {run.transactions.duplicate_blocked_count}
          </small>
        </div>
        <div className="stat">
          <label>Latency (P50 / P95 / P99)</label>
          <strong>
            {run.p50_latency_ms} / {run.p95_latency_ms} / {run.p99_latency_ms} ms
          </strong>
          <small className="neutral">
            <i /> Cleanup: {run.cleanup_status}
          </small>
        </div>
      </div>

      <section className="panel">
        <div className="panelhead">
          <h2>Evidence timeline</h2>
          <span>{run.events.length} EVENTS</span>
        </div>
        <div className="table-scroll">
          <table className="data-table">
            <thead>
              <tr>
                <th>#</th>
                <th>UTC Timestamp</th>
                <th>Phase</th>
                <th>Type</th>
                <th>Message</th>
              </tr>
            </thead>
            <tbody>
              {run.events.map((ev) => (
                <tr key={`${ev.run_id}-${ev.sequence}`}>
                  <td className="mono">{ev.sequence}</td>
                  <td className="mono">{ev.timestamp}</td>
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
