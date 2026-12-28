import React from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { motion } from 'framer-motion';
import { toast } from 'sonner';
import { Database, Gauge, Server, ShieldCheck } from 'lucide-react';
import { apiClient } from '../api/client';
import { cloudClient } from '../api/cloudClient';
import type { SystemStatus, TimingRecommendation } from '../api/types';
import { TopologyDiagram } from '../components/TopologyDiagram';

export function TopologyPage({ status }: { status?: SystemStatus }) {
  const teamId = localStorage.getItem('fc_team_id') || '';
  const [selectedEnvId, setSelectedEnvId] = React.useState('');
  const teamEnvsQ = useQuery({
    queryKey: ['cloud-envs-topo', teamId],
    queryFn: () => cloudClient.listEnvironments(teamId),
    enabled: Boolean(teamId),
    refetchInterval: 8000,
  });
  const teamEnvs = teamEnvsQ.data?.environments || [];
  const activeTeamEnv = teamEnvs.find((e) => e.id === selectedEnvId) || teamEnvs[0];
  let teamCaps: Record<string, any> = {};
  let teamTopo: Record<string, any> = {};
  try { teamCaps = JSON.parse(activeTeamEnv?.capabilities_json || '{}'); } catch { teamCaps = {}; }
  try { teamTopo = JSON.parse(activeTeamEnv?.discovered_topology_json || '{}'); } catch { teamTopo = {}; }

  const topo = status?.topology;
  const timing = status?.timing;
  const pool = status?.pool;
  const [rec, setRec] = React.useState<TimingRecommendation | null>(null);

  const recMut = useMutation({
    mutationFn: apiClient.recommendTiming,
    onSuccess: (data) => {
      setRec(data);
      toast.success(`Measured DCS P95=${data.dcs_p95_ms}ms · Recommended: ${data.recommended_name}`);
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : 'Timing probe failed'),
  });

  const rows = topo
    ? [
        topo.etcd,
        topo.patroni_a,
        topo.postgres_a,
        topo.patroni_b,
        topo.postgres_b,
        topo.haproxy,
        topo.toxiproxy,
      ]
    : [];

  return (
    <motion.div
      className="content"
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.18 }}
    >
      <div className="title">
        <div>
          <div className="eyebrow">CLUSTER ARCHITECTURE &amp; TIMING INVARIANTS</div>
          <h1>Live topology, R/W routing &amp; Patroni timing</h1>
          <p>Real-time process health, Patroni roles, HAProxy writer/reader pools, and DCS timing invariants.</p>
        </div>
        <button
          className="btn-secondary"
          onClick={() => recMut.mutate()}
          disabled={recMut.isPending || !status?.ready}
        >
          <Gauge size={14} /> {recMut.isPending ? 'Probing DCS...' : 'Probe DCS & Recommend Timing'}
        </button>
      </div>

      {teamId && teamEnvs.length > 0 && activeTeamEnv && (
        <section className="panel" style={{ marginBottom: 16 }}>
          <div className="panelhead">
            <h2>Team Database Topology — {activeTeamEnv.name}</h2>
            <select
              className="select-input"
              style={{ width: 'auto', padding: '4px 8px' }}
              value={activeTeamEnv.id}
              onChange={(e) => setSelectedEnvId(e.target.value)}
            >
              {teamEnvs.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.name} ({e.env_class})
                </option>
              ))}
            </select>
          </div>
          <div className="topo-wrap">
            <div className="topo-routing-row">
              <div className={`topo-node ${teamCaps.postgres_connected ? 'is-healthy' : 'is-degraded'}`}>
                <Server size={16} />
                <div className="topo-node-text">
                  <b>fc-agent</b>
                  <small>{teamCaps.postgres_connected ? 'Outbound HTTPS · Connected' : 'Waiting for PG probe'}</small>
                </div>
              </div>
              <div className="topo-arrow"><div className="topo-arrow-line" />→</div>
              <div className={`topo-node ${teamCaps.postgres_connected ? 'is-primary' : 'is-down'}`}>
                <Database size={16} />
                <div className="topo-node-text">
                  <div className="topo-node-title">
                    <b>PostgreSQL Writer</b>
                    <span className="role-chip is-primary">{teamTopo.writer?.role || 'primary'}</span>
                  </div>
                  <small>{teamCaps.postgres_connected ? `Reachable · port ${teamTopo.writer?.server_port || 5432}` : 'Unreachable'}</small>
                </div>
              </div>
            </div>
            <div className="topo-dcs-bar" style={{ marginTop: 12 }}>
              <div className={`topo-node compact ${teamCaps.has_replica ? 'is-healthy' : ''}`}>
                <div className="topo-node-text">
                  <b>Streaming Replicas</b>
                  <small>{teamTopo.replication?.streaming_replicas ?? 0} active</small>
                </div>
              </div>
              <div className={`topo-node compact ${teamCaps.has_patroni ? 'is-healthy' : ''}`}>
                <div className="topo-node-text">
                  <b>Patroni / etcd</b>
                  <small>{teamCaps.has_patroni ? 'Configured' : 'Not configured'}</small>
                </div>
              </div>
              <div className={`topo-node compact ${teamCaps.has_toxiproxy ? 'is-healthy' : ''}`}>
                <div className="topo-node-text">
                  <b>HAProxy / Toxiproxy</b>
                  <small>{teamCaps.has_haproxy || teamCaps.has_toxiproxy ? 'Configured' : 'Not configured'}</small>
                </div>
              </div>
            </div>
          </div>
        </section>
      )}

      <section className="panel">
        <div className="panelhead">
          <h2>Interactive data-path diagram (Public Cluster Lab)</h2>
          <span>SAMPLED {topo?.sampled_at ? new Date(topo.sampled_at).toLocaleTimeString() : '—'}</span>
        </div>
        <TopologyDiagram topology={topo} />
      </section>

      <div className="dashgrid">
        <section className="panel">
          <div className="panelhead">
            <h2>Patroni timing invariant (loop_wait + 2×retry_timeout ≤ ttl)</h2>
            <span>{timing?.valid ? 'VALID' : timing ? 'INVALID' : 'UNAVAILABLE'}</span>
          </div>
          {timing ? (
            <div style={{ padding: 16 }}>
              <div className="statgrid" style={{ gridTemplateColumns: 'repeat(2, 1fr)', marginBottom: 10 }}>
                <div className="stat">
                  <label>loop_wait / retry_timeout / ttl</label>
                  <strong className="mono">
                    {timing.loop_wait}s / {timing.retry_timeout}s / {timing.ttl}s
                  </strong>
                  <small className={timing.valid ? 'green' : 'red'}>
                    <i /> Margin: {timing.safety_margin_sec}s · Detection ~{timing.approx_detection_sec}s
                  </small>
                </div>
                <div className="stat">
                  <label>Configuration source</label>
                  <strong className="mono">{timing.is_dynamic ? 'Patroni /config' : 'Static YAML'}</strong>
                  <small className="neutral">
                    <i /> Watchdog: {timing.watchdog_mode}
                  </small>
                </div>
              </div>
              {timing.validation_errors && timing.validation_errors.length > 0 && (
                <div className="caution">
                  <b>Timing invariant violation</b>
                  <p>{timing.validation_errors.join('; ')}</p>
                </div>
              )}
            </div>
          ) : (
            <div className="tableempty" style={{ minHeight: 120 }}>
              <span>Waiting for Patroni /config response.</span>
            </div>
          )}
        </section>

        <section className="panel">
          <div className="panelhead">
            <h2>pgxpool Writer (:6432) &amp; Reader (:6433) routing</h2>
            <span>{pool?.reader_healthy ? 'STANDBY READER ACTIVE' : 'WRITER ONLY'}</span>
          </div>
          <div style={{ padding: 16 }}>
            <div className="statgrid" style={{ gridTemplateColumns: 'repeat(2, 1fr)', marginBottom: 0 }}>
              <div className="stat">
                <label>Writer pool (via Toxiproxy :15432)</label>
                <strong className="mono">
                  {pool ? `${pool.writer_acquired_conns} active / ${pool.writer_idle_conns} idle` : '—'}
                </strong>
                <small className="neutral">
                  <i /> Total conns: {pool?.writer_total_conns ?? 0}
                </small>
              </div>
              <div className="stat">
                <label>Reader pool (HAProxy standby :6433)</label>
                <strong className="mono">
                  {pool?.reader_healthy ? `Standby :${pool.reader_port}` : 'Unavailable'}
                </strong>
                <small className={pool?.reader_healthy ? 'green' : 'amber'}>
                  <i /> Total conns: {pool?.reader_total_conns ?? 0}
                </small>
              </div>
            </div>
          </div>
        </section>
      </div>

      {rec && (
        <section className="panel">
          <div className="panelhead">
            <h2>Adaptive timing recommendation (probe: {rec.probe_samples} samples)</h2>
            <span>
              DCS P50={rec.dcs_p50_ms}ms · P95={rec.dcs_p95_ms}ms · Jitter={rec.dcs_jitter_ms}ms
            </span>
          </div>
          <div style={{ padding: '12px 16px', fontSize: 12, color: 'var(--muted)' }}>
            <ShieldCheck size={14} style={{ verticalAlign: 'middle', marginRight: 6, color: 'var(--mint)' }} />
            {rec.rationale} (Recommendation-only; operator token required for live apply.)
          </div>
          <div className="table-scroll">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Profile</th>
                  <th>loop_wait</th>
                  <th>retry_timeout</th>
                  <th>ttl</th>
                  <th>Safety margin</th>
                  <th>Detection</th>
                  <th>Notes</th>
                </tr>
              </thead>
              <tbody>
                {rec.profiles.map((p) => (
                  <tr key={p.name}>
                    <td>
                      <strong>{p.name}</strong>{' '}
                      {p.recommended && <span className="state-tag completed">RECOMMENDED</span>}
                    </td>
                    <td className="mono">{p.loop_wait}s</td>
                    <td className="mono">{p.retry_timeout}s</td>
                    <td className="mono">{p.ttl}s</td>
                    <td className="mono">{p.safety_margin_sec}s</td>
                    <td className="mono">~{p.approx_detection_sec}s</td>
                    <td>{p.description}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      <section className="panel">
        <div className="panelhead">
          <h2>Component inventory</h2>
          <span>LOOPBACK-ONLY INTERNAL PORTS</span>
        </div>
        <div className="table-scroll">
          <table className="data-table">
            <thead>
              <tr>
                <th>Component</th>
                <th>Status</th>
                <th>Role</th>
                <th>Internal port</th>
                <th>Timeline</th>
                <th>Detail</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((c) => (
                <tr key={c.name}>
                  <td>
                    <strong>{c.name}</strong>
                  </td>
                  <td>
                    <span className={`state-tag ${c.status}`}>{c.status}</span>
                  </td>
                  <td className="mono">{c.role || '—'}</td>
                  <td className="mono">{c.port ? `127.0.0.1:${c.port}` : '—'}</td>
                  <td className="mono">{c.timeline ?? '—'}</td>
                  <td>{c.detail || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </motion.div>
  );
}
