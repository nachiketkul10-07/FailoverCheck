import { AgentCapabilities, ScenarioSpec } from '../types';

export const SCENARIO_CATALOG: ScenarioSpec[] = [
  {
    id: 'fc-06-replication-health',
    code: 'FC-06',
    title: 'Replication & Routing Diagnostics (Read-Only)',
    destructive: false,
    requiresApproval: false,
    requiredCapabilities: ['postgres_connected'],
    description:
      'Non-destructive read-only inspection of PostgreSQL primary/standby roles, WAL LSN replay lag, and writer/reader endpoint verification.',
  },
  {
    id: 'fc-05-tx-uncertainty',
    code: 'FC-05',
    title: 'Idempotent Workload & Duplicate Reconciliation',
    destructive: false,
    requiresApproval: false,
    requiredCapabilities: ['postgres_connected'],
    description:
      'Runs isolated writes in fc_workload_ops using unique operation_id keys and verifies duplicate/payload-mismatch rejection. Ambiguous-commit fault injection runs only when Toxiproxy is configured.',
  },
  {
    id: 'fc-02-planned-switchover',
    code: 'FC-02',
    title: 'Planned Patroni Switchover & Connection Draining',
    destructive: true,
    requiresApproval: true,
    requiredCapabilities: ['postgres_connected', 'has_replica', 'has_patroni'],
    description:
      'Drains active workload connections and executes a controlled Patroni switchover to a healthy streaming replica, measuring RTO and invariants.',
  },
  {
    id: 'fc-01-primary-crash',
    code: 'FC-01',
    title: 'Primary Failure & Automatic Failover',
    destructive: true,
    requiresApproval: true,
    requiredCapabilities: ['postgres_connected', 'has_replica', 'has_patroni', 'has_failover_adapter'],
    description:
      'Uses the configured restricted failover adapter on a staging environment to stop the primary, observe Patroni leader election, and verify recovery.',
  },
  {
    id: 'fc-03-network-interruption',
    code: 'FC-03',
    title: 'TCP Connection Interruption',
    destructive: true,
    requiresApproval: true,
    requiredCapabilities: ['postgres_connected', 'has_toxiproxy'],
    description:
      'Severs the configured fault-proxy path via Toxiproxy, observes uncertain transaction outcomes, and reconciles after restoration.',
  },
  {
    id: 'fc-04-network-latency',
    code: 'FC-04',
    title: 'Network Latency Injection',
    destructive: true,
    requiresApproval: true,
    requiredCapabilities: ['postgres_connected', 'has_toxiproxy'],
    description:
      'Injects controlled latency on the configured Toxiproxy path and measures P50/P95/P99 and pool timeout behavior.',
  },
  {
    id: 'fc-07-dcs-isolation',
    code: 'FC-07',
    title: 'DCS Isolation & Self-Fencing Verification',
    destructive: true,
    requiresApproval: true,
    requiredCapabilities: ['postgres_connected', 'has_patroni', 'has_etcd', 'has_dcs_isolation_adapter'],
    description:
      'Isolates Patroni-to-etcd traffic and verifies the primary self-fences to read-only while the standby does not split-brain.',
  },
];

export function evaluateScenarioSupport(
  scenario: ScenarioSpec,
  envClass: string,
  isDestructiveEnabled: boolean,
  caps: Partial<AgentCapabilities>
): { supported: boolean; reason: string } {
  if (scenario.destructive) {
    if (envClass === 'production') {
      return {
        supported: false,
        reason: 'Blocked — destructive scenarios are disabled on production environments',
      };
    }
    if (!isDestructiveEnabled) {
      return {
        supported: false,
        reason: 'Blocked — destructive testing is not enabled for this staging/dev environment',
      };
    }
  }

  for (const cap of scenario.requiredCapabilities) {
    if (!caps[cap]) {
      return {
        supported: false,
        reason: `Not supported — required infrastructure capability is not configured (${cap})`,
      };
    }
  }
  return { supported: true, reason: 'Supported' };
}
