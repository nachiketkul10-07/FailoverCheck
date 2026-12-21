import React from 'react';
import { useNavigate } from 'react-router-dom';
import { useMutation, useQuery } from '@tanstack/react-query';
import { motion } from 'framer-motion';
import { toast } from 'sonner';
import { Database, Play, RefreshCw, Shield } from 'lucide-react';
import { apiClient, ApiError } from '../api/client';
import type { Scenario, ScenarioOptions, SystemStatus } from '../api/types';
import { ConfirmModal } from '../components/ConfirmModal';

export function PlaygroundPage({ status }: { status?: SystemStatus }) {
  const navigate = useNavigate();
  const scenariosQ = useQuery({
    queryKey: ['scenarios'],
    queryFn: apiClient.getScenarios,
    refetchInterval: 10000,
  });

  const [selectedId, setSelectedId] = React.useState<string>('fc-01-primary-crash');
  const [options, setOptions] = React.useState<ScenarioOptions>({
    concurrency: 2,
    duration_sec: 18,
    latency_ms: 350,
  });
  const [confirmTarget, setConfirmTarget] = React.useState<Scenario | null>(null);

  const scenarios = scenariosQ.data?.scenarios || [];
  const activeScenario = scenarios.find((s) => s.id === selectedId) || scenarios[0];

  React.useEffect(() => {
    if (activeScenario) {
      setOptions(activeScenario.default_options);
    }
  }, [activeScenario?.id]);

  const startMut = useMutation({
    mutationFn: ({ id, opts }: { id: string; opts: ScenarioOptions }) =>
      apiClient.startRun(id, opts),
    onSuccess: (run) => {
      setConfirmTarget(null);
      toast.success(`Started ${run.scenario_code}`);
      navigate(`/runs/${run.id}`);
    },
    onError: (err) => {
      setConfirmTarget(null);
      if (err instanceof ApiError) {
        toast.error(err.message);
      } else {
        toast.error('Failed to start run');
      }
    },
  });

  const recoverMut = useMutation({
    mutationFn: apiClient.recoverCluster,
    onSuccess: () => toast.info('Cluster recovery initiated'),
    onError: (err) => toast.error(err instanceof Error ? err.message : 'Recovery failed'),
  });

  const canRun =
    Boolean(status?.ready) &&
    !status?.active_run_id &&
    (status?.cooldown_remaining_sec || 0) === 0;

  return (
    <motion.div
      className="content"
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.18 }}
    >
      <div className="title">
        <div>
          <div className="eyebrow">CONTROLLED EXPERIMENTS</div>
          <h1>Failover playground</h1>
          <p>Select an allowlisted failure scenario, configure bounded parameters, and execute against the live Patroni cluster.</p>
        </div>
        {status?.state === 'degraded' && (
          <button className="btn-secondary" onClick={() => recoverMut.mutate()} disabled={recoverMut.isPending}>
            <RefreshCw size={14} /> Recover cluster
          </button>
        )}
      </div>

      {!canRun && (
        <div className="notice">
          <div className="noticeicon">
            <Shield size={18} />
          </div>
          <div>
            <b>
              {status?.active_run_id
                ? 'A test run is already in progress'
                : (status?.cooldown_remaining_sec || 0) > 0
                ? `Cooldown active (${status?.cooldown_remaining_sec}s remaining)`
                : `Execution disabled (${status?.state || 'offline'})`}
            </b>
            <p>{status?.reason || 'Waiting for verified cluster readiness.'}</p>
          </div>
          <span className="state">{status?.active_run_id ? 'LOCKED' : 'BLOCKED'}</span>
        </div>
      )}

      <div className="playground-grid">
        <div className="scenario-list">
          {scenarios.map((sc) => (
            <button
              key={sc.id}
              className={`scenario-card-btn ${activeScenario?.id === sc.id ? 'selected' : ''}`}
              onClick={() => setSelectedId(sc.id)}
            >
              <div className="scenario-card-top">
                <span className="eyebrow">{sc.code}</span>
                <span className={`tag-mini ${sc.destructive ? 'warn' : ''}`}>
                  {sc.destructive ? 'DESTRUCTIVE' : 'NON-DESTRUCTIVE'}
                </span>
              </div>
              <h3>{sc.title}</h3>
              <p>{sc.description}</p>
            </button>
          ))}
        </div>

        {activeScenario && (
          <div className="panel" style={{ padding: 20 }}>
            <div className="scenario-detail-head">
              <span className="scenarioicon">
                <Database size={18} />
              </span>
              <div>
                <div className="eyebrow">SCENARIO {activeScenario.code}</div>
                <h2 style={{ margin: '4px 0' }}>{activeScenario.title}</h2>
              </div>
            </div>

            <p style={{ fontSize: 13, color: 'var(--muted)', lineHeight: 1.6 }}>
              {activeScenario.description}
            </p>

            <div className="caution">
              <b>What will fail &amp; impact</b>
              <p>{activeScenario.what_will_fail} — {activeScenario.impact}</p>
            </div>

            <div className="tags" style={{ marginBottom: 16 }}>
              {activeScenario.expected_observations.map((obs) => (
                <span key={obs}>{obs}</span>
              ))}
            </div>

            <div className="form-grid">
              <label className="form-field">
                <span>
                  Workload workers ({activeScenario.limits.min_concurrency}–
                  {activeScenario.limits.max_concurrency})
                </span>
                <input
                  type="number"
                  min={activeScenario.limits.min_concurrency}
                  max={activeScenario.limits.max_concurrency}
                  value={options.concurrency}
                  onChange={(e) =>
                    setOptions((o) => ({ ...o, concurrency: Number(e.target.value) || 1 }))
                  }
                />
              </label>

              <label className="form-field">
                <span>
                  Duration sec ({activeScenario.limits.min_duration_sec}–
                  {activeScenario.limits.max_duration_sec})
                </span>
                <input
                  type="number"
                  min={activeScenario.limits.min_duration_sec}
                  max={activeScenario.limits.max_duration_sec}
                  value={options.duration_sec}
                  onChange={(e) =>
                    setOptions((o) => ({ ...o, duration_sec: Number(e.target.value) || 10 }))
                  }
                />
              </label>

              {activeScenario.supports_latency && (
                <label className="form-field">
                  <span>
                    Injected latency ms ({activeScenario.limits.min_latency_ms}–
                    {activeScenario.limits.max_latency_ms})
                  </span>
                  <input
                    type="number"
                    min={activeScenario.limits.min_latency_ms}
                    max={activeScenario.limits.max_latency_ms}
                    value={options.latency_ms || 350}
                    onChange={(e) =>
                      setOptions((o) => ({ ...o, latency_ms: Number(e.target.value) || 350 }))
                    }
                  />
                </label>
              )}
            </div>

            <div style={{ marginTop: 18, display: 'flex', justifyContent: 'flex-end' }}>
              <button
                className={`primary ${!canRun ? 'disabled' : ''}`}
                disabled={!canRun}
                onClick={() => setConfirmTarget(activeScenario)}
              >
                <Play size={14} fill="currentColor" /> Run {activeScenario.code}
              </button>
            </div>
          </div>
        )}
      </div>

      <section className="panel">
        <div className="panelhead">
          <h2>Preflight checks</h2>
          <span>LIVE BACKEND ONLY</span>
        </div>
        <div className="checkrow">
          <span>Cluster readiness</span>
          <small>{status?.ready ? 'Passed (ready)' : status?.state || 'Not ready'}</small>
        </div>
        <div className="checkrow">
          <span>Streaming WAL replication</span>
          <small>
            {status?.topology.replication.healthy
              ? `Healthy (${status.topology.replication.sent_lsn})`
              : 'Not verified'}
          </small>
        </div>
        <div className="checkrow">
          <span>Global single-run lock</span>
          <small>{status?.active_run_id ? `Locked by ${status.active_run_id.slice(0, 8)}` : 'Available'}</small>
        </div>
        <div className="checkrow">
          <span>Container memory headroom</span>
          <small>
            {status?.memory
              ? `${status.memory.headroom_mb.toFixed(1)} MB free (${status.memory.usage_percent.toFixed(0)}% used)`
              : 'Unknown'}
          </small>
        </div>
        <div className="checkrow">
          <span>Run cooldown</span>
          <small>
            {(status?.cooldown_remaining_sec || 0) === 0
              ? 'Ready'
              : `${status?.cooldown_remaining_sec}s remaining`}
          </small>
        </div>
      </section>

      <ConfirmModal
        scenario={confirmTarget}
        options={options}
        onCancel={() => setConfirmTarget(null)}
        onConfirm={() => {
          if (confirmTarget) {
            startMut.mutate({ id: confirmTarget.id, opts: options });
          }
        }}
        isSubmitting={startMut.isPending}
      />
    </motion.div>
  );
}
