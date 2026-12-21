import React from 'react';
import { AlertTriangle, X } from 'lucide-react';
import type { Scenario, ScenarioOptions } from '../api/types';

interface ConfirmModalProps {
  scenario: Scenario | null;
  options: ScenarioOptions;
  onCancel: () => void;
  onConfirm: () => void;
  isSubmitting: boolean;
}

export function ConfirmModal({
  scenario,
  options,
  onCancel,
  onConfirm,
  isSubmitting,
}: ConfirmModalProps) {
  React.useEffect(() => {
    if (!scenario) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCancel();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [scenario, onCancel]);

  if (!scenario) return null;

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="confirm-title">
      <div className="modal-card">
        <div className="modal-head">
          <span className="modal-icon">
            <AlertTriangle size={18} />
          </span>
          <div>
            <div className="eyebrow">CONFIRM EXECUTION · {scenario.code}</div>
            <h2 id="confirm-title">{scenario.title}</h2>
          </div>
          <button className="modal-close" onClick={onCancel} aria-label="Close dialog">
            <X size={16} />
          </button>
        </div>

        <p className="modal-body">{scenario.impact}</p>

        <div className="modal-meta">
          <div>
            <span>Target fault</span>
            <strong>{scenario.what_will_fail}</strong>
          </div>
          <div>
            <span>Bounded options</span>
            <strong>
              {options.concurrency} workers · {options.duration_sec}s
              {scenario.supports_latency && options.latency_ms ? ` · ${options.latency_ms}ms latency` : ''}
            </strong>
          </div>
        </div>

        <div className="modal-actions">
          <button className="btn-secondary" onClick={onCancel} disabled={isSubmitting}>
            Cancel
          </button>
          <button className="primary" onClick={onConfirm} disabled={isSubmitting}>
            {isSubmitting ? 'Starting...' : 'Confirm & run real test'}
          </button>
        </div>
      </div>
    </div>
  );
}
