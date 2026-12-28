import { describe, expect, it } from 'vitest';
import { handleRequest } from '../src/index';
import { evaluateScenarioSupport, SCENARIO_CATALOG } from '../src/jobs/scenarios';
import { sanitizeText, sha256Hex } from '../src/security/crypto';
import { buildCorsHeaders, MemoryRateLimiter } from '../src/security/ratelimit';
import type { Env } from '../src/types';

function createMockEnv(overrides: Partial<Env> = {}): { env: Env; tables: Record<string, any[]> } {
  const tables: Record<string, any[]> = {
    users: [],
    sessions: [],
    teams: [],
    memberships: [],
    invitations: [],
    environments: [],
    agents: [],
    jobs: [],
    job_events: [],
    reports: [],
    report_artifacts: [],
    audit_logs: [],
    usage_counters: [],
  };

  function makeStmt(sql: string, args: unknown[] = []) {
    const stmt: any = {
      bind: (...b: unknown[]) => makeStmt(sql, b),
      first: async () => {
        const res = await stmt.all();
        return res.results[0] ?? null;
      },
      all: async () => {
        const s = sql.replace(/\s+/g, ' ').trim();
        if (s.startsWith('SELECT 1')) return { results: [{ ok: 1 }] };
        if (s.includes('FROM sessions s JOIN users u')) {
          const sess = tables.sessions.find((x) => x.token_hash === args[0]);
          if (!sess) return { results: [] };
          const u = tables.users.find((x) => x.id === sess.user_id);
          return { results: u ? [{ ...u, session_id: sess.id, csrf_token: sess.csrf_token, expires_at: sess.expires_at }] : [] };
        }
        if (s.includes('FROM memberships WHERE team_id = ? AND user_id = ?')) {
          return { results: tables.memberships.filter((m) => m.team_id === args[0] && m.user_id === args[1]) };
        }
        if (s.includes('FROM environments WHERE id = ? AND team_id = ?')) {
          return { results: tables.environments.filter((e) => e.id === args[0] && e.team_id === args[1]) };
        }
        if (s.includes('FROM agents WHERE enrollment_code_hash = ?')) {
          return { results: tables.agents.filter((a) => a.enrollment_code_hash === args[0]) };
        }
        if (s.includes('FROM agents WHERE token_hash = ?')) {
          return { results: tables.agents.filter((a) => a.token_hash === args[0]) };
        }
        if (s.includes('FROM agents WHERE id = ? AND team_id = ?')) {
          return { results: tables.agents.filter((a) => a.id === args[0] && a.team_id === args[1]) };
        }
        if (s.includes('FROM reports WHERE id = ? AND team_id = ?')) {
          return { results: tables.reports.filter((r) => r.id === args[0] && r.team_id === args[1]) };
        }
        if (s.includes('FROM reports WHERE job_id = ?')) {
          return { results: tables.reports.filter((r) => r.job_id === args[0]) };
        }
        if (s.includes('FROM report_artifacts WHERE r2_key = ? AND team_id = ? AND job_id = ?')) {
          return { results: tables.report_artifacts.filter((a) => a.r2_key === args[0] && a.team_id === args[1] && a.job_id === args[2]) };
        }
        if (s.includes('SELECT size_bytes FROM report_artifacts WHERE r2_key = ? AND team_id = ?')) {
          return { results: tables.report_artifacts.filter((a) => a.r2_key === args[0] && a.team_id === args[1]) };
        }
        if (s.includes('FROM report_artifacts WHERE r2_key = ? AND team_id = ?')) {
          return { results: tables.report_artifacts.filter((a) => a.r2_key === args[0] && a.team_id === args[1]) };
        }
        if (s.includes('FROM invitations WHERE token_hash = ?')) {
          return { results: tables.invitations.filter((i) => i.token_hash === args[0]) };
        }
        if (s.includes('SELECT COALESCE(SUM(size_bytes), 0) AS removed_bytes')) {
          const list = tables.report_artifacts.filter((a) => a.job_id === args[0] && a.team_id === args[1]);
          const sum = list.reduce((acc, a) => acc + Number(a.size_bytes || 0), 0);
          return { results: [{ removed_bytes: sum, cnt: list.length }] };
        }
        if (s.includes('SELECT COALESCE(SUM(size_bytes), 0) AS total_bytes FROM report_artifacts')) {
          const sum = tables.report_artifacts.reduce((acc, a) => acc + Number(a.size_bytes || 0), 0);
          return { results: [{ total_bytes: sum }] };
        }
        if (s.includes('SELECT COALESCE(SUM(size_bytes), 0) AS team_bytes')) {
          const list = tables.report_artifacts.filter((a) => a.team_id === args[0]);
          const sum = list.reduce((acc, a) => acc + Number(a.size_bytes || 0), 0);
          const jobs = new Set(list.map((a) => a.job_id));
          return { results: [{ team_bytes: sum, report_count: jobs.size }] };
        }
        if (s.includes('SELECT COALESCE(SUM(d1_writes), 0) AS writes FROM usage_counters')) {
          const sum = tables.usage_counters
            .filter((u) => u.period_day === args[0])
            .reduce((acc, u) => acc + Number(u.d1_writes || 0), 0);
          return { results: [{ writes: sum }] };
        }
        if (s.includes('FROM jobs WHERE team_id = ? AND idempotency_key = ?')) {
          return { results: tables.jobs.filter((j) => j.team_id === args[0] && j.idempotency_key === args[1]) };
        }
        if (s.includes('FROM jobs WHERE id = ? AND team_id = ? AND agent_id = ? AND lease_token_hash = ? AND lease_expires_at > ?')) {
          return {
            results: tables.jobs.filter(
              (j) =>
                j.id === args[0] &&
                j.team_id === args[1] &&
                j.agent_id === args[2] &&
                j.lease_token_hash === args[3] &&
                j.lease_expires_at > (args[4] as string) &&
                (j.status === 'leased' || j.status === 'running')
            ),
          };
        }
        if (s.includes('SELECT environment_id, scenario_id FROM jobs WHERE id = ? AND team_id = ?')) {
          return { results: tables.jobs.filter((j) => j.id === args[0] && j.team_id === args[1]) };
        }
        if (s.includes('SELECT status, agent_id FROM jobs WHERE id = ? AND team_id = ?')) {
          return { results: tables.jobs.filter((j) => j.id === args[0] && j.team_id === args[1]) };
        }
        if (s.includes('FROM jobs WHERE id = ? AND team_id = ?')) {
          return { results: tables.jobs.filter((j) => j.id === args[0] && j.team_id === args[1]) };
        }
        if (s.includes('FROM jobs WHERE team_id = ? AND environment_id = ?')) {
          const now = args[2] as string;
          return {
            results: tables.jobs.filter(
              (j) =>
                j.team_id === args[0] &&
                j.environment_id === args[1] &&
                (j.status === 'queued' || ((j.status === 'leased' || j.status === 'running') && j.lease_expires_at <= now))
            ),
          };
        }
        return { results: [] };
      },
      run: async () => {
        const s = sql.replace(/\s+/g, ' ').trim();
        if (s.startsWith('INSERT INTO teams')) {
          tables.teams.push({ id: args[0], name: args[1], slug: args[2], created_by: args[3], created_at: args[4] });
        } else if (s.startsWith('INSERT INTO memberships (team_id, user_id, role, created_at) SELECT')) {
          const inv = tables.invitations.find((i) => i.id === args[4] && i.acceptance_token === args[5]);
          if (inv) {
            const exists = tables.memberships.some((m) => m.team_id === args[0] && m.user_id === args[1]);
            if (!exists) {
              tables.memberships.push({ team_id: args[0], user_id: args[1], role: args[2], created_at: args[3] });
              return { meta: { changes: 1 } };
            }
          }
          return { meta: { changes: 0 } };
        } else if (s.startsWith('INSERT INTO memberships')) {
          tables.memberships.push({ team_id: args[0], user_id: args[1], role: args[2], created_at: args[3] });
        } else if (s.startsWith('INSERT INTO audit_logs (team_id, actor_user_id, actor_agent_id, action, target_type, target_id, metadata_json, created_at) SELECT')) {
          const inv = tables.invitations.find((i) => i.id === args[8] && i.acceptance_token === args[9]);
          if (inv) {
            tables.audit_logs.push({ team_id: args[0], actor_user_id: args[1], action: args[3], target_type: args[4], target_id: args[5] });
            return { meta: { changes: 1 } };
          }
          return { meta: { changes: 0 } };
        } else if (s.startsWith('INSERT INTO audit_logs')) {
          tables.audit_logs.push({ team_id: args[0], actor_user_id: args[1], action: args[3], target_type: args[4], target_id: args[5] });
        } else if (s.startsWith('INSERT INTO environments')) {
          tables.environments.push({
            id: args[0], team_id: args[1], name: args[2], env_class: args[3],
            is_destructive_enabled: args[4], require_two_person_approval: args[5],
            capabilities_json: '{}', created_by: args[6], created_at: args[7],
          });
        } else if (s.startsWith('INSERT INTO agents')) {
          tables.agents.push({
            id: args[0], team_id: args[1], environment_id: args[2], name: args[3],
            enrollment_code_hash: args[4], enrollment_expires_at: args[5], status: 'pending',
            token_hash: null, revoked_at: null, created_by: args[6], created_at: args[7],
          });
        } else if (s.startsWith('UPDATE agents SET token_hash = ?, enrollment_code_hash = NULL')) {
          const a = tables.agents.find((x) => x.id === args[5] && x.enrollment_code_hash === args[6] && x.token_hash === null);
          if (a) { a.token_hash = args[0]; a.enrollment_code_hash = null; a.status = 'online'; return { meta: { changes: 1 } }; }
          return { meta: { changes: 0 } };
        } else if (s.startsWith("UPDATE agents SET status = 'revoked'")) {
          const a = tables.agents.find((x) => x.id === args[1] && x.team_id === args[2]);
          if (a) { a.status = 'revoked'; a.revoked_at = args[0]; a.token_hash = null; return { meta: { changes: 1 } }; }
          return { meta: { changes: 0 } };
        } else if (s.startsWith('INSERT INTO jobs')) {
          tables.jobs.push({
            id: args[0], team_id: args[1], environment_id: args[2], scenario_id: args[3],
            status: args[4], idempotency_key: args[5], options_json: args[6], requested_by: args[7], created_at: args[8],
          });
        } else if (s.startsWith("UPDATE jobs SET status = 'leased'")) {
          const now = args[6] as string;
          const j = tables.jobs.find(
            (x) =>
              x.id === args[4] &&
              x.team_id === args[5] &&
              (x.status === 'queued' || ((x.status === 'leased' || x.status === 'running') && x.lease_expires_at <= now))
          );
          if (j) { j.status = 'leased'; j.agent_id = args[0]; j.lease_token_hash = args[1]; j.lease_expires_at = args[2]; return { meta: { changes: 1 } }; }
          return { meta: { changes: 0 } };
        } else if (s.startsWith("UPDATE jobs SET status = 'running', lease_expires_at = ?")) {
          const now = args[5] as string;
          const j = tables.jobs.find(
            (x) =>
              x.id === args[1] &&
              x.team_id === args[2] &&
              x.agent_id === args[3] &&
              x.lease_token_hash === args[4] &&
              x.lease_expires_at > now &&
              (x.status === 'leased' || x.status === 'running')
          );
          if (j) { j.status = 'running'; j.lease_expires_at = args[0]; return { meta: { changes: 1 } }; }
          return { meta: { changes: 0 } };
        } else if (s.startsWith("UPDATE jobs SET status = 'cancelled'")) {
          const j = tables.jobs.find(
            (x) =>
              x.id === args[1] &&
              x.team_id === args[2] &&
              ['pending_approval', 'queued', 'leased', 'running'].includes(x.status)
          );
          if (j) { j.status = 'cancelled'; j.completed_at = args[0]; j.lease_token_hash = null; j.lease_expires_at = null; return { meta: { changes: 1 } }; }
          return { meta: { changes: 0 } };
        } else if (s.startsWith('UPDATE jobs SET status = ?, completed_at = ?, lease_token_hash = NULL')) {
          const now = args[8] as string;
          const j = tables.jobs.find(
            (x) =>
              x.id === args[4] &&
              x.team_id === args[5] &&
              x.agent_id === args[6] &&
              x.lease_token_hash === args[7] &&
              x.lease_expires_at > now &&
              (x.status === 'leased' || x.status === 'running')
          );
          if (j) {
            j.status = args[0]; j.completed_at = args[1]; j.lease_token_hash = null; j.lease_expires_at = null;
            j.summary_json = args[2]; j.error_message = args[3];
            return { meta: { changes: 1 } };
          }
          return { meta: { changes: 0 } };
        } else if (s.startsWith('UPDATE invitations SET accepted_by = ?, accepted_at = ?, acceptance_token = ?')) {
          const now = args[4] as string;
          const inv = tables.invitations.find(
            (i) => i.id === args[3] && !i.accepted_at && !i.revoked_at && i.expires_at > now
          );
          if (inv) {
            inv.accepted_by = args[0]; inv.accepted_at = args[1]; inv.acceptance_token = args[2];
            return { meta: { changes: 1 } };
          }
          return { meta: { changes: 0 } };
        } else if (s.startsWith("UPDATE jobs SET status = 'queued', approved_by")) {
          const j = tables.jobs.find(
            (x) => x.id === args[2] && x.team_id === args[3] && x.status === 'pending_approval' && x.requested_by !== args[4]
          );
          if (j) { j.status = 'queued'; j.approved_by = args[0]; j.approved_at = args[1]; return { meta: { changes: 1 } }; }
          return { meta: { changes: 0 } };
        } else if (s.startsWith('UPDATE usage_counters SET d1_writes = MAX(0, d1_writes + ?)')) {
          const existing = tables.usage_counters.find((u) => u.team_id === args[2] && u.period_day === args[3]);
          if (existing) {
            existing.d1_writes = Math.max(0, existing.d1_writes + Number(args[0]));
            existing.d1_artifact_bytes_stored = Math.max(0, existing.d1_artifact_bytes_stored + Number(args[1]));
            return { meta: { changes: 1 } };
          }
          return { meta: { changes: 0 } };
        } else if (s.startsWith('INSERT INTO usage_counters (team_id, period_day, worker_requests, d1_writes, d1_artifact_bytes_stored) SELECT')) {
          const day = args[4] as string;
          const reserve = Number(args[6]);
          const cap = Number(args[7]);
          const totalToday = tables.usage_counters
            .filter((u) => u.period_day === day)
            .reduce((acc, u) => acc + Number(u.d1_writes || 0), 0);
          if (totalToday + reserve > cap) {
            return { meta: { changes: 0 } };
          }
          const existing = tables.usage_counters.find((u) => u.team_id === args[0] && u.period_day === args[1]);
          if (existing) {
            existing.worker_requests += Number(args[2]);
            existing.d1_writes += Number(args[3]);
          } else {
            tables.usage_counters.push({
              team_id: args[0], period_day: args[1],
              worker_requests: Number(args[2]), d1_writes: Number(args[3]), d1_artifact_bytes_stored: 0,
            });
          }
          return { meta: { changes: 1 } };
        } else if (s.startsWith('INSERT INTO global_usage_counters (period_day, worker_requests, d1_writes) SELECT')) {
          const day = args[3] as string;
          const reserve = Number(args[5]);
          const cap = Number(args[6]);
          const totalToday = tables.usage_counters
            .filter((u) => u.period_day === day)
            .reduce((acc, u) => acc + Number(u.d1_writes || 0), 0);
          if (totalToday + reserve > cap) {
            return { meta: { changes: 0 } };
          }
          return { meta: { changes: 1 } };
        } else if (s.startsWith('INSERT INTO global_usage_counters')) {
          return { meta: { changes: 1 } };
        } else if (s.startsWith('INSERT INTO usage_counters (team_id, period_day, worker_requests, d1_writes, d1_artifact_bytes_stored) VALUES (?, ?, 0,')) {
          const existing = tables.usage_counters.find((u) => u.team_id === args[0] && u.period_day === args[1]);
          if (existing) {
            existing.d1_writes = Math.max(0, existing.d1_writes + Number(args[2]));
            existing.d1_artifact_bytes_stored = Math.max(0, existing.d1_artifact_bytes_stored + Number(args[3]));
          } else {
            tables.usage_counters.push({
              team_id: args[0], period_day: args[1],
              worker_requests: 0,
              d1_writes: Math.max(0, Number(args[2])),
              d1_artifact_bytes_stored: Math.max(0, Number(args[3])),
            });
          }
        } else if (s.startsWith('INSERT INTO usage_counters')) {
          const existing = tables.usage_counters.find((u) => u.team_id === args[0] && u.period_day === args[1]);
          if (existing) {
            existing.worker_requests += Number(args[2]);
            existing.d1_writes += Number(args[3]);
            existing.d1_artifact_bytes_stored = Math.max(0, existing.d1_artifact_bytes_stored + Number(args[4]));
          } else {
            tables.usage_counters.push({
              team_id: args[0], period_day: args[1],
              worker_requests: Number(args[2]), d1_writes: Number(args[3]),
              d1_artifact_bytes_stored: Math.max(0, Number(args[4])),
            });
          }
        } else if (s.startsWith('INSERT OR IGNORE INTO job_events')) {
          tables.job_events.push({ job_id: args[0], team_id: args[1], seq: args[2], phase: args[3], event_type: args[4], message: args[7] });
        } else if (s.startsWith('INSERT INTO report_artifacts')) {
          const idx = tables.report_artifacts.findIndex((a) => a.r2_key === args[0]);
          const row = { r2_key: args[0], team_id: args[1], job_id: args[2], format: args[3], content_type: args[4], body_text: args[5], size_bytes: args[6], upload_token: args[7], created_at: args[8] };
          if (idx >= 0) tables.report_artifacts[idx] = row; else tables.report_artifacts.push(row);
        } else if (s.startsWith('UPDATE report_artifacts SET body_text = ?, content_type = ?, size_bytes = ?, upload_token = ?')) {
          const art = tables.report_artifacts.find(
            (a) => a.r2_key === args[4] && a.team_id === args[5] && a.upload_token === args[6]
          );
          if (art) {
            art.body_text = args[0]; art.content_type = args[1]; art.size_bytes = args[2]; art.upload_token = args[3];
            return { meta: { changes: 1 } };
          }
          return { meta: { changes: 0 } };
        } else if (s.startsWith('DELETE FROM report_artifacts WHERE r2_key = ? AND team_id = ? AND upload_token = ?')) {
          const before = tables.report_artifacts.length;
          tables.report_artifacts = tables.report_artifacts.filter(
            (a) => !(a.r2_key === args[0] && a.team_id === args[1] && a.upload_token === args[2])
          );
          return { meta: { changes: before - tables.report_artifacts.length } };
        } else if (s.startsWith('DELETE FROM report_artifacts WHERE r2_key = ?')) {
          tables.report_artifacts = tables.report_artifacts.filter((a) => a.r2_key !== args[0]);
        } else if (s.startsWith('DELETE FROM report_artifacts WHERE job_id = ? AND team_id = ?')) {
          const before = tables.report_artifacts.length;
          tables.report_artifacts = tables.report_artifacts.filter((a) => !(a.job_id === args[0] && a.team_id === args[1]));
          return { meta: { changes: before - tables.report_artifacts.length } };
        } else if (s.startsWith('INSERT INTO reports')) {
          tables.reports.push({
            id: args[0], job_id: args[1], team_id: args[2], environment_id: args[3], scenario_id: args[4],
            outcome: args[5], r2_key_json: args[6], checksum_sha256: args[9], size_bytes: args[10],
          });
        } else if (s.startsWith('DELETE FROM reports WHERE id = ? AND team_id = ?')) {
          tables.reports = tables.reports.filter((r) => !(r.id === args[0] && r.team_id === args[1]));
        }
        return { meta: { changes: 1 } };
      },
    };
    return stmt;
  }

  const DB = {
    prepare: (sql: string) => makeStmt(sql),
    batch: async (stmts: any[]) => Promise.all(stmts.map((s) => s.run())),
  } as unknown as D1Database;

  const env: Env = {
    DB,
    ENVIRONMENT: 'staging',
    ALLOWED_ORIGINS: 'https://failovercheck-team-staging.pages.dev',
    FREE_TIER_D1_ARTIFACTS_MAX_BYTES: '1048576',
    FREE_TIER_D1_DAILY_WRITES_CAP: '80000',
    ...overrides,
  };
  return { env, tables };
}

describe('Security & Capability Matrix', () => {
  it('sanitizes PostgreSQL DSNs, bearer tokens, and passwords', () => {
    const out = sanitizeText('connect failed: postgresql://admin:supersecret@db.internal:5432/prod?password=abc Bearer tok123');
    expect(out).not.toContain('supersecret');
    expect(out).not.toContain('tok123');
    expect(out).not.toContain('abc');
    expect(out).toContain('[REDACTED_DSN]');
  });

  it('enforces strict CORS allowlist and rate limiting', () => {
    const hBad = buildCorsHeaders('https://evil.example', 'https://failovercheck-team-staging.pages.dev');
    expect(hBad['Access-Control-Allow-Origin']).toBeUndefined();
    const hOk = buildCorsHeaders('https://failovercheck-team-staging.pages.dev', 'https://failovercheck-team-staging.pages.dev');
    expect(hOk['Access-Control-Allow-Origin']).toBe('https://failovercheck-team-staging.pages.dev');

    const rl = new MemoryRateLimiter(2, 60_000);
    expect(rl.allow('1.2.3.4').allowed).toBe(true);
    expect(rl.allow('1.2.3.4').allowed).toBe(true);
    expect(rl.allow('1.2.3.4').allowed).toBe(false);
  });

  it('blocks destructive scenarios on production and unsupported adapters', () => {
    const fc01 = SCENARIO_CATALOG.find((s) => s.id === 'fc-01-primary-crash')!;
    const fc06 = SCENARIO_CATALOG.find((s) => s.id === 'fc-06-replication-health')!;

    expect(evaluateScenarioSupport(fc01, 'production', true, { postgres_connected: true, has_replica: true, has_patroni: true, has_failover_adapter: true }).supported).toBe(false);
    expect(evaluateScenarioSupport(fc01, 'staging', false, { postgres_connected: true, has_replica: true, has_patroni: true, has_failover_adapter: true }).supported).toBe(false);
    const missingAdapter = evaluateScenarioSupport(fc01, 'staging', true, { postgres_connected: true, has_replica: true, has_patroni: true });
    expect(missingAdapter.supported).toBe(false);
    expect(missingAdapter.reason).toContain('Not supported');
    expect(evaluateScenarioSupport(fc06, 'production', false, { postgres_connected: true }).supported).toBe(true);
  });
});

describe('Job Lifecycle, Lease Races & D1 Artifact Quotas', () => {
  it('prevents cancelled job from receiving events, artifacts, or completion', async () => {
    const { env, tables } = createMockEnv();
    const future = new Date(Date.now() + 3600_000).toISOString();

    tables.users.push({ id: 'u-1', github_id: '1', github_login: 'op', display_name: 'Op', avatar_url: '', email: '', created_at: future });
    tables.sessions.push({ id: 's-1', user_id: 'u-1', token_hash: await sha256Hex('tok-1'), csrf_token: 'csrf-1', expires_at: future });
    tables.teams.push({ id: 't-1', name: 'T1', slug: 't1', created_by: 'u-1', created_at: future });
    tables.memberships.push({ team_id: 't-1', user_id: 'u-1', role: 'owner', created_at: future });
    tables.environments.push({ id: 'e-1', team_id: 't-1', name: 'stg', env_class: 'staging', is_destructive_enabled: 0, require_two_person_approval: 0, capabilities_json: JSON.stringify({ postgres_connected: true }), created_by: 'u-1', created_at: future });
    tables.agents.push({ id: 'a-1', team_id: 't-1', environment_id: 'e-1', name: 'ag1', token_hash: await sha256Hex('fca_a1'), status: 'online', revoked_at: null });
    tables.jobs.push({ id: 'j-1', team_id: 't-1', environment_id: 'e-1', scenario_id: 'fc-06-replication-health', status: 'queued', idempotency_key: 'k1', options_json: '{}', requested_by: 'u-1', created_at: future });

    // Claim job
    const claimRes = await handleRequest(new Request('https://api.test/api/agent/jobs/claim', { method: 'POST', headers: { Authorization: 'Bearer fca_a1' } }), env);
    const { job } = (await claimRes.json()) as any;
    expect(job.id).toBe('j-1');

    // Cancel job
    const cancelRes = await handleRequest(new Request('https://api.test/api/v1/teams/t-1/jobs/j-1/cancel', {
      method: 'POST',
      headers: { Cookie: 'fc_session=tok-1', 'X-CSRF-Token': 'csrf-1' },
    }), env);
    expect(cancelRes.status).toBe(200);
    expect(tables.jobs[0].lease_token_hash).toBeNull();

    // Old agent tries to post events -> 409, no events inserted, job remains cancelled
    const evRes = await handleRequest(new Request('https://api.test/api/agent/jobs/j-1/events', {
      method: 'POST',
      headers: { Authorization: 'Bearer fca_a1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ lease_token: job.lease_token, events: [{ seq: 1, phase: 'running', event_type: 'x', component: 'pg', message: 'hi' }] }),
    }), env);
    expect(evRes.status).toBe(409);
    expect(tables.job_events).toHaveLength(0);
    expect(tables.jobs[0].status).toBe('cancelled');

    // Old agent tries to complete -> rejected (409 without report, 400 with missing artifact), no report registered
    const compRes = await handleRequest(new Request('https://api.test/api/agent/jobs/j-1/complete', {
      method: 'POST',
      headers: { Authorization: 'Bearer fca_a1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ lease_token: job.lease_token, status: 'passed' }),
    }), env);
    expect(compRes.status).toBe(409);
    expect(tables.reports).toHaveLength(0);
    expect(tables.jobs[0].status).toBe('cancelled');
  });

  it('handles lease expiration, concurrent claim exclusion, and reassignment isolation', async () => {
    const { env, tables } = createMockEnv();
    const future = new Date(Date.now() + 3600_000).toISOString();
    const past = new Date(Date.now() - 60_000).toISOString();

    tables.teams.push({ id: 't-1', name: 'T1', slug: 't1', created_by: 'u-1', created_at: future });
    tables.environments.push({ id: 'e-1', team_id: 't-1', name: 'stg', env_class: 'staging', is_destructive_enabled: 0, require_two_person_approval: 0, capabilities_json: '{}', created_by: 'u-1', created_at: future });
    tables.agents.push(
      { id: 'a-1', team_id: 't-1', environment_id: 'e-1', name: 'ag1', token_hash: await sha256Hex('fca_a1'), status: 'online', revoked_at: null },
      { id: 'a-2', team_id: 't-1', environment_id: 'e-1', name: 'ag2', token_hash: await sha256Hex('fca_a2'), status: 'online', revoked_at: null }
    );
    tables.jobs.push({ id: 'j-race', team_id: 't-1', environment_id: 'e-1', scenario_id: 'fc-06-replication-health', status: 'queued', idempotency_key: 'kr', options_json: '{}', requested_by: 'u-1', created_at: future });

    // Two agents attempt to claim the same queued job; only one wins
    const [c1, c2] = await Promise.all([
      handleRequest(new Request('https://api.test/api/agent/jobs/claim', { method: 'POST', headers: { Authorization: 'Bearer fca_a1' } }), env),
      handleRequest(new Request('https://api.test/api/agent/jobs/claim', { method: 'POST', headers: { Authorization: 'Bearer fca_a2' } }), env),
    ]);
    const j1 = ((await c1.json()) as any).job;
    const j2 = ((await c2.json()) as any).job;
    expect(Boolean(j1) !== Boolean(j2)).toBe(true);

    const winnerJob = j1 ?? j2;
    const winnerAuth = j1 ? 'Bearer fca_a1' : 'Bearer fca_a2';
    const loserAuth = j1 ? 'Bearer fca_a2' : 'Bearer fca_a1';
    const loserAgentId = j1 ? 'a-2' : 'a-1';

    // Expire winner's lease and let the other agent reclaim it
    tables.jobs[0].lease_expires_at = past;
    const reclaimRes = await handleRequest(new Request('https://api.test/api/agent/jobs/claim', { method: 'POST', headers: { Authorization: loserAuth } }), env);
    const reclaimed = ((await reclaimRes.json()) as any).job;
    expect(reclaimed.id).toBe('j-race');
    expect(tables.jobs[0].agent_id).toBe(loserAgentId);

    // Old winner tries to upload report after reassignment -> 409, no artifact persisted
    const staleUp = await handleRequest(new Request('https://api.test/api/agent/jobs/j-race/report/json', {
      method: 'PUT',
      headers: { Authorization: winnerAuth, 'X-Job-Lease': winnerJob.lease_token },
      body: '{"ok":false}',
    }), env);
    expect(staleUp.status).toBe(409);
    expect(tables.report_artifacts).toHaveLength(0);

    // Reclaimer uploads and completes cleanly
    const up2 = await handleRequest(new Request('https://api.test/api/agent/jobs/j-race/report/json', {
      method: 'PUT',
      headers: { Authorization: loserAuth, 'X-Job-Lease': reclaimed.lease_token },
      body: '{"ok":true}',
    }), env);
    expect(up2.status).toBe(200);
    const comp2 = await handleRequest(new Request('https://api.test/api/agent/jobs/j-race/complete', {
      method: 'POST',
      headers: { Authorization: loserAuth, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        lease_token: reclaimed.lease_token,
        status: 'passed',
        report: { r2_key_json: 'teams/t-1/jobs/j-race/report.json', checksum_sha256: 'deadbeef', size_bytes: 11 },
      }),
    }), env);
    expect(comp2.status).toBe(200);
    expect(tables.jobs[0].status).toBe('passed');
    expect(tables.reports).toHaveLength(1);
  });

  it('enforces D1 artifact 512KB/cap limits, deletion cleanup, and tenant isolation', async () => {
    const { env, tables } = createMockEnv({ FREE_TIER_D1_ARTIFACTS_MAX_BYTES: '100' });
    const future = new Date(Date.now() + 3600_000).toISOString();

    tables.users.push(
      { id: 'u-a', github_id: '1', github_login: 'a', display_name: 'A', avatar_url: '', email: '', created_at: future },
      { id: 'u-b', github_id: '2', github_login: 'b', display_name: 'B', avatar_url: '', email: '', created_at: future }
    );
    tables.sessions.push(
      { id: 's-a', user_id: 'u-a', token_hash: await sha256Hex('tok-a'), csrf_token: 'csrf-a', expires_at: future },
      { id: 's-b', user_id: 'u-b', token_hash: await sha256Hex('tok-b'), csrf_token: 'csrf-b', expires_at: future }
    );
    tables.teams.push({ id: 't-a', name: 'A', slug: 'a', created_by: 'u-a', created_at: future });
    tables.memberships.push({ team_id: 't-a', user_id: 'u-a', role: 'owner', created_at: future });
    tables.agents.push({ id: 'ag-a', team_id: 't-a', environment_id: 'e-a', name: 'ag', token_hash: await sha256Hex('fca_a'), status: 'online', revoked_at: null });
    tables.jobs.push({
      id: 'j-cap', team_id: 't-a', environment_id: 'e-a', agent_id: 'ag-a',
      scenario_id: 'fc-06-replication-health', status: 'running',
      lease_token_hash: await sha256Hex('l-a'), lease_expires_at: future,
      idempotency_key: 'kc', options_json: '{}', requested_by: 'u-a', created_at: future,
    });

    // 60 bytes succeeds
    const okUp = await handleRequest(new Request('https://api.test/api/agent/jobs/j-cap/report/json', {
      method: 'PUT',
      headers: { Authorization: 'Bearer fca_a', 'X-Job-Lease': 'l-a' },
      body: 'x'.repeat(60),
    }), env);
    expect(okUp.status).toBe(200);

    // Another 60 bytes exceeds 100-byte cap -> 507, not persisted
    const overUp = await handleRequest(new Request('https://api.test/api/agent/jobs/j-cap/report/html', {
      method: 'PUT',
      headers: { Authorization: 'Bearer fca_a', 'X-Job-Lease': 'l-a' },
      body: 'y'.repeat(60),
    }), env);
    expect(overUp.status).toBe(507);
    expect(tables.report_artifacts).toHaveLength(1);

    // Complete job so report exists
    await handleRequest(new Request('https://api.test/api/agent/jobs/j-cap/complete', {
      method: 'POST',
      headers: { Authorization: 'Bearer fca_a', 'Content-Type': 'application/json' },
      body: JSON.stringify({ lease_token: 'l-a', status: 'passed', report: { r2_key_json: 'teams/t-a/jobs/j-cap/report.json', checksum_sha256: 'chk', size_bytes: 60 } }),
    }), env);
    const repId = tables.reports[0].id;

    // Cross-tenant u-b cannot download or delete t-a's report
    const crossGet = await handleRequest(new Request(`https://api.test/api/v1/teams/t-a/reports/${repId}?format=json`, {
      headers: { Cookie: 'fc_session=tok-b' },
    }), env);
    expect(crossGet.status).toBe(403);

    // Owner u-a deletes report -> deletes report_artifacts and frees quota
    const delRes = await handleRequest(new Request(`https://api.test/api/v1/teams/t-a/reports/${repId}`, {
      method: 'DELETE',
      headers: { Cookie: 'fc_session=tok-a', 'X-CSRF-Token': 'csrf-a' },
    }), env);
    expect(delRes.status).toBe(200);
    expect(tables.report_artifacts).toHaveLength(0);
    expect(tables.reports).toHaveLength(0);
  });

  it('enforces atomic invitation acceptance, stale approval rejection, missing artifact guard, and replacement quota', async () => {
    const { env, tables } = createMockEnv({ FREE_TIER_D1_ARTIFACTS_MAX_BYTES: '100' });
    const future = new Date(Date.now() + 3600_000).toISOString();

    tables.users.push(
      { id: 'u-1', github_id: '1', github_login: 'owner', display_name: 'Owner', avatar_url: '', email: '', created_at: future },
      { id: 'u-2', github_id: '2', github_login: 'u2', display_name: 'U2', avatar_url: '', email: '', created_at: future },
      { id: 'u-3', github_id: '3', github_login: 'u3', display_name: 'U3', avatar_url: '', email: '', created_at: future }
    );
    tables.sessions.push(
      { id: 's-1', user_id: 'u-1', token_hash: await sha256Hex('tok-1'), csrf_token: 'csrf-1', expires_at: future },
      { id: 's-2', user_id: 'u-2', token_hash: await sha256Hex('tok-2'), csrf_token: 'csrf-2', expires_at: future },
      { id: 's-3', user_id: 'u-3', token_hash: await sha256Hex('tok-3'), csrf_token: 'csrf-3', expires_at: future }
    );
    tables.teams.push({ id: 't-1', name: 'T1', slug: 't1', created_by: 'u-1', created_at: future });
    tables.memberships.push({ team_id: 't-1', user_id: 'u-1', role: 'owner', created_at: future });
    tables.invitations.push({
      id: 'inv-1', team_id: 't-1', token_hash: await sha256Hex('inv_once'),
      role: 'operator', invited_email: '', created_by: 'u-1', expires_at: future,
      accepted_by: null, accepted_at: null, revoked_at: null, created_at: future,
    });

    // Concurrent invitation acceptance: only 1 wins
    const [acc1, acc2] = await Promise.all([
      handleRequest(new Request('https://api.test/api/v1/invitations/accept', {
        method: 'POST', headers: { Cookie: 'fc_session=tok-2', 'X-CSRF-Token': 'csrf-2', 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: 'inv_once' }),
      }), env),
      handleRequest(new Request('https://api.test/api/v1/invitations/accept', {
        method: 'POST', headers: { Cookie: 'fc_session=tok-3', 'X-CSRF-Token': 'csrf-3', 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: 'inv_once' }),
      }), env),
    ]);
    expect([acc1.status, acc2.status].sort()).toEqual([200, 409]);

    // Stale approval after cancellation -> 409, job stays cancelled
    tables.jobs.push({
      id: 'j-appr', team_id: 't-1', environment_id: 'e-1', scenario_id: 'fc-02-planned-switchover',
      status: 'cancelled', idempotency_key: 'ka', options_json: '{}', requested_by: 'u-2', created_at: future,
    });
    const staleAppr = await handleRequest(new Request('https://api.test/api/v1/teams/t-1/jobs/j-appr/approve', {
      method: 'POST', headers: { Cookie: 'fc_session=tok-1', 'X-CSRF-Token': 'csrf-1' },
    }), env);
    expect(staleAppr.status).toBe(409);
    expect(tables.jobs[0].status).toBe('cancelled');

    // Completion rejected when referenced artifact is missing
    tables.agents.push({ id: 'a-1', team_id: 't-1', environment_id: 'e-1', name: 'ag', token_hash: await sha256Hex('fca_1'), status: 'online', revoked_at: null });
    tables.jobs.push({
      id: 'j-rep', team_id: 't-1', environment_id: 'e-1', agent_id: 'a-1', scenario_id: 'fc-06-replication-health',
      status: 'running', lease_token_hash: await sha256Hex('l1'), lease_expires_at: future,
      idempotency_key: 'kr', options_json: '{}', requested_by: 'u-1', created_at: future,
    });
    const missingArtComp = await handleRequest(new Request('https://api.test/api/agent/jobs/j-rep/complete', {
      method: 'POST',
      headers: { Authorization: 'Bearer fca_1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ lease_token: 'l1', status: 'passed', report: { r2_key_json: 'teams/t-1/jobs/j-rep/report.json', checksum_sha256: 'chk', size_bytes: 10 } }),
    }), env);
    expect(missingArtComp.status).toBe(400);
    expect(tables.jobs[1].status).toBe('running');

    // Artifact replacement updates delta accurately instead of double-counting
    await handleRequest(new Request('https://api.test/api/agent/jobs/j-rep/report/json', {
      method: 'PUT', headers: { Authorization: 'Bearer fca_1', 'X-Job-Lease': 'l1' }, body: 'a'.repeat(60),
    }), env);
    const replaceRes = await handleRequest(new Request('https://api.test/api/agent/jobs/j-rep/report/json', {
      method: 'PUT', headers: { Authorization: 'Bearer fca_1', 'X-Job-Lease': 'l1' }, body: 'b'.repeat(80),
    }), env);
    expect(replaceRes.status).toBe(200);
    expect(tables.usage_counters[0].d1_artifact_bytes_stored).toBe(80);

    // Replacement exceeding 100-byte cap -> 507, AND original 80-byte artifact remains intact
    const overCap = await handleRequest(new Request('https://api.test/api/agent/jobs/j-rep/report/json', {
      method: 'PUT', headers: { Authorization: 'Bearer fca_1', 'X-Job-Lease': 'l1' }, body: 'c'.repeat(101),
    }), env);
    expect(overCap.status).toBe(507);
    expect(tables.report_artifacts).toHaveLength(1);
    expect(tables.report_artifacts[0].body_text).toBe('b'.repeat(80));
    expect(tables.usage_counters[0].d1_artifact_bytes_stored).toBe(80);
  });

  it('preserves old artifact on lease expiry during replacement, cleans up cancelled job bytes, and accounts all D1 writes', async () => {
    const { env, tables } = createMockEnv({ FREE_TIER_D1_ARTIFACTS_MAX_BYTES: '200' });
    const future = new Date(Date.now() + 3600_000).toISOString();
    const past = new Date(Date.now() - 60_000).toISOString();

    tables.users.push(
      { id: 'u-1', github_id: '1', github_login: 'op', display_name: 'Op', avatar_url: '', email: '', created_at: future },
      { id: 'u-2', github_id: '2', github_login: 'm2', display_name: 'M2', avatar_url: '', email: '', created_at: future }
    );
    tables.sessions.push({ id: 's-1', user_id: 'u-1', token_hash: await sha256Hex('tok-1'), csrf_token: 'csrf-1', expires_at: future });
    tables.teams.push({ id: 't-1', name: 'T1', slug: 't1', created_by: 'u-1', created_at: future });
    tables.memberships.push(
      { team_id: 't-1', user_id: 'u-1', role: 'owner', created_at: future },
      { team_id: 't-1', user_id: 'u-2', role: 'viewer', created_at: future }
    );
    tables.environments.push({
      id: 'e-1', team_id: 't-1', name: 'stg', env_class: 'staging',
      is_destructive_enabled: 0, require_two_person_approval: 1, capabilities_json: '{}', created_by: 'u-1', created_at: future,
    });
    tables.agents.push({
      id: 'a-1', team_id: 't-1', environment_id: 'e-1', name: 'ag',
      token_hash: await sha256Hex('fca_1'), status: 'online', revoked_at: null,
    });
    tables.jobs.push({
      id: 'j-1', team_id: 't-1', environment_id: 'e-1', agent_id: 'a-1', scenario_id: 'fc-06-replication-health',
      status: 'running', lease_token_hash: await sha256Hex('l1'), lease_expires_at: future,
      idempotency_key: 'k1', options_json: '{}', requested_by: 'u-1', created_at: future,
    });

    // Upload initial 50-byte JSON and 40-byte HTML artifacts
    const upJson = await handleRequest(new Request('https://api.test/api/agent/jobs/j-1/report/json', {
      method: 'PUT', headers: { Authorization: 'Bearer fca_1', 'X-Job-Lease': 'l1' }, body: 'j'.repeat(50),
    }), env);
    expect(upJson.status).toBe(200);
    const upHtml = await handleRequest(new Request('https://api.test/api/agent/jobs/j-1/report/html', {
      method: 'PUT', headers: { Authorization: 'Bearer fca_1', 'X-Job-Lease': 'l1' }, body: 'h'.repeat(40),
    }), env);
    expect(upHtml.status).toBe(200);
    expect(tables.usage_counters[0].d1_artifact_bytes_stored).toBe(90);

    // Concurrent uploads targeting the same JSON artifact respect 200-byte cap
    const [cu1, cu2] = await Promise.all([
      handleRequest(new Request('https://api.test/api/agent/jobs/j-1/report/json', {
        method: 'PUT', headers: { Authorization: 'Bearer fca_1', 'X-Job-Lease': 'l1' }, body: 'x'.repeat(120),
      }), env),
      handleRequest(new Request('https://api.test/api/agent/jobs/j-1/report/json', {
        method: 'PUT', headers: { Authorization: 'Bearer fca_1', 'X-Job-Lease': 'l1' }, body: 'y'.repeat(120),
      }), env),
    ]);
    expect([cu1.status, cu2.status]).toContain(200);
    const actualSum = tables.report_artifacts.reduce((acc, a) => acc + Number(a.size_bytes), 0);
    expect(actualSum).toBeLessThanOrEqual(200);
    expect(tables.usage_counters[0].d1_artifact_bytes_stored).toBe(actualSum);

    // Cancel job -> deletes both partial artifacts and resets d1_artifact_bytes_stored to 0
    const cancelRes = await handleRequest(new Request('https://api.test/api/v1/teams/t-1/jobs/j-1/cancel', {
      method: 'POST', headers: { Cookie: 'fc_session=tok-1', 'X-CSRF-Token': 'csrf-1' },
    }), env);
    expect(cancelRes.status).toBe(200);
    expect(tables.report_artifacts).toHaveLength(0);
    expect(tables.usage_counters[0].d1_artifact_bytes_stored).toBe(0);

    // Cancelling again (already terminal) -> 409, does not underflow bytes
    const cancelAgain = await handleRequest(new Request('https://api.test/api/v1/teams/t-1/jobs/j-1/cancel', {
      method: 'POST', headers: { Cookie: 'fc_session=tok-1', 'X-CSRF-Token': 'csrf-1' },
    }), env);
    expect(cancelAgain.status).toBe(409);
    expect(tables.usage_counters[0].d1_artifact_bytes_stored).toBe(0);

    // Verify member role update, invitation create, env patch, agent rotate/revoke all record D1 writes
    const writesBefore = tables.usage_counters[0].d1_writes;
    await handleRequest(new Request('https://api.test/api/v1/teams/t-1/members/u-2', {
      method: 'PATCH',
      headers: { Cookie: 'fc_session=tok-1', 'X-CSRF-Token': 'csrf-1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ role: 'operator' }),
    }), env);
    await handleRequest(new Request('https://api.test/api/v1/teams/t-1/invitations', {
      method: 'POST',
      headers: { Cookie: 'fc_session=tok-1', 'X-CSRF-Token': 'csrf-1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ role: 'viewer' }),
    }), env);
    await handleRequest(new Request('https://api.test/api/v1/teams/t-1/environments/e-1', {
      method: 'PATCH',
      headers: { Cookie: 'fc_session=tok-1', 'X-CSRF-Token': 'csrf-1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ is_destructive_enabled: false, require_two_person_approval: true }),
    }), env);
    await handleRequest(new Request('https://api.test/api/v1/teams/t-1/agents/a-1/rotate-token', {
      method: 'POST', headers: { Cookie: 'fc_session=tok-1', 'X-CSRF-Token': 'csrf-1' },
    }), env);
    await handleRequest(new Request('https://api.test/api/v1/teams/t-1/agents/a-1/revoke', {
      method: 'POST', headers: { Cookie: 'fc_session=tok-1', 'X-CSRF-Token': 'csrf-1' },
    }), env);
    expect(tables.usage_counters[0].d1_writes).toBe(writesBefore + 5 * 3);

    // Expired and revoked invitations are rejected
    tables.invitations.push(
      { id: 'inv-exp', team_id: 't-1', token_hash: await sha256Hex('tok_exp'), role: 'viewer', invited_email: '', created_by: 'u-1', expires_at: past, accepted_by: null, accepted_at: null, revoked_at: null, created_at: past },
      { id: 'inv-rev', team_id: 't-1', token_hash: await sha256Hex('tok_rev'), role: 'viewer', invited_email: '', created_by: 'u-1', expires_at: future, accepted_by: null, accepted_at: null, revoked_at: future, created_at: future }
    );
    const expRes = await handleRequest(new Request('https://api.test/api/v1/invitations/accept', {
      method: 'POST', headers: { Cookie: 'fc_session=tok-1', 'X-CSRF-Token': 'csrf-1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: 'tok_exp' }),
    }), env);
    expect(expRes.status).toBe(410);
    const revRes = await handleRequest(new Request('https://api.test/api/v1/invitations/accept', {
      method: 'POST', headers: { Cookie: 'fc_session=tok-1', 'X-CSRF-Token': 'csrf-1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: 'tok_rev' }),
    }), env);
    expect(revRes.status).toBe(404);
  });

  it('rolls back invitation consumption if membership/audit batch fails', async () => {
    const { env, tables } = createMockEnv();
    const future = new Date(Date.now() + 3600_000).toISOString();
    tables.users.push({ id: 'u-2', github_id: '2', github_login: 'u2', display_name: 'U2', avatar_url: '', email: '', created_at: future });
    tables.sessions.push({ id: 's-2', user_id: 'u-2', token_hash: await sha256Hex('tok-2'), csrf_token: 'csrf-2', expires_at: future });
    tables.invitations.push({
      id: 'inv-rec', team_id: 't-1', token_hash: await sha256Hex('tok_rec'), role: 'operator',
      invited_email: '', created_by: 'u-1', expires_at: future, accepted_by: null, accepted_at: null, revoked_at: null, created_at: future,
    });

    const origBatch = env.DB.batch.bind(env.DB);
    (env.DB as any).batch = async () => {
      throw new Error('simulated D1 batch failure');
    };

    const failRes = await handleRequest(new Request('https://api.test/api/v1/invitations/accept', {
      method: 'POST', headers: { Cookie: 'fc_session=tok-2', 'X-CSRF-Token': 'csrf-2', 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: 'tok_rec' }),
    }), env);
    expect(failRes.status).toBe(500);
    expect(tables.invitations[0].accepted_at).toBeNull();
    expect(tables.invitations[0].accepted_by).toBeNull();
    expect(tables.memberships).toHaveLength(0);
    (env.DB as any).batch = origBatch;
  });

  it('restores original artifact when lease expires during replacement upload', async () => {
    const { env, tables } = createMockEnv({ FREE_TIER_D1_ARTIFACTS_MAX_BYTES: '500' });
    const future = new Date(Date.now() + 3600_000).toISOString();
    const past = new Date(Date.now() - 60_000).toISOString();
    tables.users.push({ id: 'u-1', github_id: '1', github_login: 'op', display_name: 'Op', avatar_url: '', email: '', created_at: future });
    tables.sessions.push({ id: 's-1', user_id: 'u-1', token_hash: await sha256Hex('tok-1'), csrf_token: 'csrf-1', expires_at: future });
    tables.teams.push({ id: 't-1', name: 'T1', slug: 't1', created_by: 'u-1', created_at: future });
    tables.memberships.push({ team_id: 't-1', user_id: 'u-1', role: 'owner', created_at: future });
    tables.agents.push({ id: 'a-1', team_id: 't-1', environment_id: 'e-1', name: 'ag', token_hash: await sha256Hex('fca_1'), status: 'online', revoked_at: null });
    tables.jobs.push({
      id: 'j-exp', team_id: 't-1', environment_id: 'e-1', agent_id: 'a-1', scenario_id: 'fc-06-replication-health',
      status: 'running', lease_token_hash: await sha256Hex('l1'), lease_expires_at: future,
      idempotency_key: 'ke', options_json: '{}', requested_by: 'u-1', created_at: future,
    });
    tables.reports.push({
      id: 'r-exp', job_id: 'j-exp', team_id: 't-1', environment_id: 'e-1', scenario_id: 'fc-06-replication-health',
      outcome: 'passed', r2_key_json: 'teams/t-1/jobs/j-exp/report.json', checksum_sha256: 'chk', size_bytes: 12,
    });

    await handleRequest(new Request('https://api.test/api/agent/jobs/j-exp/report/json', {
      method: 'PUT', headers: { Authorization: 'Bearer fca_1', 'X-Job-Lease': 'l1' }, body: '{"v":"good"}',
    }), env);

    // Expire lease right as the replacement INSERT runs
    const origPrepare = env.DB.prepare.bind(env.DB);
    let expiredOnce = false;
    (env.DB as any).prepare = (sql: string) => {
      if (!expiredOnce && sql.includes('INSERT INTO report_artifacts')) {
        expiredOnce = true;
        tables.jobs[0].lease_expires_at = past;
      }
      return origPrepare(sql);
    };

    const repRes = await handleRequest(new Request('https://api.test/api/agent/jobs/j-exp/report/json', {
      method: 'PUT', headers: { Authorization: 'Bearer fca_1', 'X-Job-Lease': 'l1' }, body: '{"v":"stale-new"}',
    }), env);
    expect(repRes.status).toBe(409);
    (env.DB as any).prepare = origPrepare;

    // Original good artifact is still downloadable and usage counter is unchanged
    const dl = await handleRequest(new Request('https://api.test/api/v1/teams/t-1/reports/r-exp?format=json', {
      headers: { Cookie: 'fc_session=tok-1' },
    }), env);
    expect(dl.status).toBe(200);
    expect(await dl.text()).toBe('{"v":"good"}');
    expect(tables.usage_counters[0].d1_artifact_bytes_stored).toBe(12);
  });

  it('enforces atomic D1 write reservation under concurrency, upload_token isolation on identical content, and same-user invitation race', async () => {
    const { env, tables } = createMockEnv({ FREE_TIER_D1_DAILY_WRITES_CAP: '10', FREE_TIER_D1_ARTIFACTS_MAX_BYTES: '500' });
    const future = new Date(Date.now() + 3600_000).toISOString();
    const today = new Date().toISOString().slice(0, 10);

    tables.users.push(
      { id: 'u-1', github_id: '1', github_login: 'op', display_name: 'Op', avatar_url: '', email: '', created_at: future },
      { id: 'u-2', github_id: '2', github_login: 'u2', display_name: 'U2', avatar_url: '', email: '', created_at: future }
    );
    tables.sessions.push(
      { id: 's-1', user_id: 'u-1', token_hash: await sha256Hex('tok-1'), csrf_token: 'csrf-1', expires_at: future },
      { id: 's-2', user_id: 'u-2', token_hash: await sha256Hex('tok-2'), csrf_token: 'csrf-2', expires_at: future }
    );
    tables.teams.push({ id: 't-1', name: 'T1', slug: 't1', created_by: 'u-1', created_at: future });
    tables.memberships.push({ team_id: 't-1', user_id: 'u-1', role: 'owner', created_at: future });
    tables.environments.push({
      id: 'e-1', team_id: 't-1', name: 'stg', env_class: 'staging',
      is_destructive_enabled: 0, require_two_person_approval: 0, capabilities_json: '{"postgres_connected":true}', created_by: 'u-1', created_at: future,
    });
    tables.usage_counters.push({
      team_id: 't-1', period_day: today, worker_requests: 0, d1_writes: 6, d1_artifact_bytes_stored: 0,
    });

    // 3 concurrent job creations reserving 3 writes each (2 + 1) when 6/10 used: only 1 can succeed (6+3=9 <= 10)
    const [j1, j2, j3] = await Promise.all([
      handleRequest(new Request('https://api.test/api/v1/teams/t-1/jobs', {
        method: 'POST', headers: { Cookie: 'fc_session=tok-1', 'X-CSRF-Token': 'csrf-1', 'Content-Type': 'application/json' },
        body: JSON.stringify({ environment_id: 'e-1', scenario_id: 'fc-06-replication-health', idempotency_key: 'k1' }),
      }), env),
      handleRequest(new Request('https://api.test/api/v1/teams/t-1/jobs', {
        method: 'POST', headers: { Cookie: 'fc_session=tok-1', 'X-CSRF-Token': 'csrf-1', 'Content-Type': 'application/json' },
        body: JSON.stringify({ environment_id: 'e-1', scenario_id: 'fc-06-replication-health', idempotency_key: 'k2' }),
      }), env),
      handleRequest(new Request('https://api.test/api/v1/teams/t-1/jobs', {
        method: 'POST', headers: { Cookie: 'fc_session=tok-1', 'X-CSRF-Token': 'csrf-1', 'Content-Type': 'application/json' },
        body: JSON.stringify({ environment_id: 'e-1', scenario_id: 'fc-06-replication-health', idempotency_key: 'k3' }),
      }), env),
    ]);
    expect([j1.status, j2.status, j3.status].sort()).toEqual([201, 429, 429]);
    expect(tables.usage_counters[0].d1_writes).toBe(9);

    // Reset cap for remaining assertions
    env.FREE_TIER_D1_DAILY_WRITES_CAP = '80000';

    // Same user sends two concurrent invitation accept requests -> [200, 409], only 1 membership + 1 audit
    tables.invitations.push({
      id: 'inv-same', team_id: 't-1', token_hash: await sha256Hex('tok_same'), role: 'operator',
      invited_email: '', created_by: 'u-1', expires_at: future, accepted_by: null, accepted_at: null, revoked_at: null, created_at: future,
    });
    const [su1, su2] = await Promise.all([
      handleRequest(new Request('https://api.test/api/v1/invitations/accept', {
        method: 'POST', headers: { Cookie: 'fc_session=tok-2', 'X-CSRF-Token': 'csrf-2', 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: 'tok_same' }),
      }), env),
      handleRequest(new Request('https://api.test/api/v1/invitations/accept', {
        method: 'POST', headers: { Cookie: 'fc_session=tok-2', 'X-CSRF-Token': 'csrf-2', 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: 'tok_same' }),
      }), env),
    ]);
    expect([su1.status, su2.status].sort()).toEqual([200, 409]);
    expect(tables.memberships.filter((m) => m.user_id === 'u-2')).toHaveLength(1);
    expect(tables.audit_logs.filter((a) => a.action === 'invitation.accepted')).toHaveLength(1);

    // Two concurrent identical-content uploads where first loses lease mid-flight -> second upload is NOT deleted
    tables.agents.push({ id: 'a-1', team_id: 't-1', environment_id: 'e-1', name: 'ag', token_hash: await sha256Hex('fca_1'), status: 'online', revoked_at: null });
    tables.jobs.push({
      id: 'j-ident', team_id: 't-1', environment_id: 'e-1', agent_id: 'a-1', scenario_id: 'fc-06-replication-health',
      status: 'running', lease_token_hash: await sha256Hex('l1'), lease_expires_at: future,
      idempotency_key: 'ki', options_json: '{}', requested_by: 'u-1', created_at: future,
    });
    const origPrepare = env.DB.prepare.bind(env.DB);
    let postInsertSeen = false;
    (env.DB as any).prepare = (sql: string) => {
      if (!postInsertSeen && sql.includes('SELECT id FROM jobs')) {
        postInsertSeen = true;
        // Second upload with identical content overwrites with its own upload_token before first finishes
        const idx = tables.report_artifacts.findIndex((a) => a.r2_key === 'teams/t-1/jobs/j-ident/report.json');
        if (idx >= 0) {
          tables.report_artifacts[idx].upload_token = 'winner-token';
        }
        // Expire first upload's lease so it triggers rollbackUpload()
        tables.jobs[1].lease_expires_at = '2000-01-01T00:00:00Z';
      }
      return origPrepare(sql);
    };
    const staleIdent = await handleRequest(new Request('https://api.test/api/agent/jobs/j-ident/report/json', {
      method: 'PUT', headers: { Authorization: 'Bearer fca_1', 'X-Job-Lease': 'l1' }, body: '{"same":true}',
    }), env);
    expect(staleIdent.status).toBe(409);
    (env.DB as any).prepare = origPrepare;
    // Failed upload with identical content did NOT delete or overwrite the winner's upload_token
    expect(tables.report_artifacts).toHaveLength(1);
    expect(tables.report_artifacts[0].upload_token).toBe('winner-token');
  });
});
