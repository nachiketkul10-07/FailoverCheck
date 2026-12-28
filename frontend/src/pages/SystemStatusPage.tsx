import React from 'react';
import { motion } from 'framer-motion';
import type { SystemStatus } from '../api/types';

function formatBytesMB(bytes?: number) {
  if (!bytes) return '—';
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function SystemStatusPage({
  status,
  isError,
}: {
  status?: SystemStatus;
  isError: boolean;
}) {
  return (
    <motion.div
      className="content"
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.18 }}
    >
      <div className="title">
        <div>
          <div className="eyebrow">RUNTIME &amp; CGROUP TELEMETRY</div>
          <h1>System status</h1>
          <p>Live container memory, CPU quota, cold-start boot ID, and free-tier capacity state.</p>
        </div>
      </div>

      <div className="statgrid">
        <div className="stat">
          <label>API availability</label>
          <strong>{isError ? 'Offline / Waking' : 'Online'}</strong>
          <small className={isError ? 'red' : 'green'}>
            <i /> {status ? `Uptime ${status.uptime_sec}s` : 'Awaiting response'}
          </small>
        </div>

        <div className="stat">
          <label>Memory usage / limit</label>
          <strong>
            {status
              ? `${formatBytesMB(status.memory.current_bytes)} / ${formatBytesMB(status.memory.limit_bytes)}`
              : '—'}
          </strong>
          <small className="neutral">
            <i /> Peak: {formatBytesMB(status?.memory.peak_bytes)} · Headroom:{' '}
            {status ? `${status.memory.headroom_mb.toFixed(1)} MB` : '—'}
          </small>
        </div>

        <div className="stat">
          <label>CPU cgroup quota &amp; throttling</label>
          <strong>
            {status?.cpu.cores_limit ? `${status.cpu.cores_limit.toFixed(2)} cores` : status?.cpu.quota_raw || '—'}
          </strong>
          <small className="neutral">
            <i /> Throttled: {status?.cpu.nr_throttled ?? 0} periods ({((status?.cpu.throttled_usec ?? 0) / 1000).toFixed(1)} ms)
          </small>
        </div>

        <div className="stat">
          <label>pgxpool &amp; Cooldown</label>
          <strong>{status?.active_run_id ? status.active_run_id.slice(0, 8) : 'Idle'}</strong>
          <small className="neutral">
            <i /> Writer conns: {status?.pool?.writer_total_conns ?? 0} · Reader conns: {status?.pool?.reader_total_conns ?? 0} · Cooldown: {status?.cooldown_remaining_sec ?? 0}s
          </small>
        </div>
      </div>

      <section className="panel">
        <div className="panelhead">
          <h2>Disclosed platform limitations</h2>
          <span>BOOT {status?.boot_id?.slice(0, 8) || '—'}</span>
        </div>
        {(status?.limitations || [
          'Public Lab spins down after 15 minutes of inactivity (~1 min cold start); Cloud Control Plane on Cloudflare stays online.',
          'Single-host laboratory: primary, replica, and etcd share one container.',
          'Ephemeral filesystem: server run history resets on container restart.',
        ]).map((lim) => (
          <div className="checkrow" key={lim}>
            <span>{lim}</span>
          </div>
        ))}
      </section>
    </motion.div>
  );
}
