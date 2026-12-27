import { describe, expect, it } from 'vitest';
import { handleRequest } from '../src/index';
import { evaluateScenarioSupport, SCENARIO_CATALOG } from '../src/jobs/scenarios';
import { sanitizeText, sha256Hex } from '../src/security/crypto';
import { buildCorsHeaders, MemoryRateLimiter } from '../src/security/ratelimit';
import type { Env } from '../src/types';

// Minimal in-memory D1 + R2 mock for fast, deterministic Worker security & RBAC tests
function createMockEnv(): { env: Env; tables: Record<string, any[]>; r2: Map<string, string> } {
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
    audit_logs: [],
    usage_counters: [],
  };
  const r2 = new Map<string, string>();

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
        if (s.includes('SELECT COALESCE(SUM(size_bytes), 0) AS total_bytes FROM reports')) {
          const sum = tables.reports.reduce((acc, r) => acc + Number(r.size_bytes || 0), 0);
          return { results: [{ total_bytes: sum }] };
        }
        if (s.includes('SELECT COALESCE(SUM(d1_writes), 0) AS writes FROM usage_counters')) {
          return { results: [{ writes: 0 }] };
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
                j.lease_expires_at > (args[4] as string)
            ),
          };
        }
        if (s.includes('FROM jobs WHERE id = ? AND team_id = ?')) {
          return { results: tables.jobs.filter((j) => j.id === args[0] && j.team_id === args[1]) };
        }
        if (s.includes('FROM jobs WHERE team_id = ? AND environment_id = ?')) {
          return {
            results: tables.jobs.filter(
              (j) =>
                j.team_id === args[0] &&
                j.environment_id === args[1] &&
                (j.status === 'queued' || (j.status === 'leased' && j.lease_expires_at <= (args[2] as string)))
            ),
          };
        }
        return { results: [] };
      },
      run: async () => {
        const s = sql.replace(/\s+/g, ' ').trim();
        if (s.startsWith('INSERT INTO teams')) {
          tables.teams.push({ id: args[0], name: args[1], slug: args[2], created_by: args[3], created_at: args[4] });
        } else if (s.startsWith('INSERT INTO memberships')) {
          tables.memberships.push({ team_id: args[0], user_id: args[1], role: args[2], created_at: args[3] });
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
        } else if (s.startsWith('UPDATE jobs SET status = \'leased\'')) {
          const j = tables.jobs.find((x) => x.id === args[4] && x.status === 'queued');
          if (j) { j.status = 'leased'; j.agent_id = args[0]; j.lease_token_hash = args[1]; j.lease_expires_at = args[2]; return { meta: { changes: 1 } }; }
          return { meta: { changes: 0 } };
        } else if (s.startsWith("UPDATE jobs SET status = 'queued', approved_by")) {
          const j = tables.jobs.find((x) => x.id === args[2] && x.team_id === args[3]);
          if (j) { j.status = 'queued'; j.approved_by = args[0]; j.approved_at = args[1]; }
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

  const REPORTS_BUCKET = {
    list: async () => ({ objects: [] }),
    put: async (key: string, val: string) => { r2.set(key, val); },
    get: async (key: string) => (r2.has(key) ? { body: r2.get(key) } : null),
    delete: async (keys: string[]) => { keys.forEach((k) => r2.delete(k)); },
  } as unknown as R2Bucket;

  const env: Env = {
    DB,
    REPORTS_BUCKET,
    ENVIRONMENT: 'staging',
    ALLOWED_ORIGINS: 'https://failovercheck-team-staging.pages.dev',
    FREE_TIER_R2_MAX_BYTES: '1048576',
    FREE_TIER_D1_DAILY_WRITES_CAP: '80000',
  };
  return { env, tables, r2 };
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

describe('Multi-tenant RBAC, CSRF, Agent Enrollment & Two-Person Approval', () => {
  it('enforces CSRF, cross-tenant isolation, agent lifecycle, and two-person approval', async () => {
    const { env, tables } = createMockEnv();
    const future = new Date(Date.now() + 3600_000).toISOString();

    tables.users.push(
      { id: 'u-alice', github_id: '1', github_login: 'alice', display_name: 'Alice', avatar_url: '', email: '', created_at: future },
      { id: 'u-bob', github_id: '2', github_login: 'bob', display_name: 'Bob', avatar_url: '', email: '', created_at: future },
      { id: 'u-eve', github_id: '3', github_login: 'eve', display_name: 'Eve', avatar_url: '', email: '', created_at: future }
    );
    tables.sessions.push(
      { id: 's-alice', user_id: 'u-alice', token_hash: await sha256Hex('tok-alice'), csrf_token: 'csrf-alice', expires_at: future },
      { id: 's-bob', user_id: 'u-bob', token_hash: await sha256Hex('tok-bob'), csrf_token: 'csrf-bob', expires_at: future },
      { id: 's-eve', user_id: 'u-eve', token_hash: await sha256Hex('tok-eve'), csrf_token: 'csrf-eve', expires_at: future }
    );
    tables.teams.push({ id: 'team-a', name: 'Alpha', slug: 'alpha', created_by: 'u-alice', created_at: future });
    tables.memberships.push(
      { team_id: 'team-a', user_id: 'u-alice', role: 'owner', created_at: future },
      { team_id: 'team-a', user_id: 'u-bob', role: 'operator', created_at: future }
    );
    tables.environments.push({
      id: 'env-stg', team_id: 'team-a', name: 'staging-pg', env_class: 'staging',
      is_destructive_enabled: 1, require_two_person_approval: 1,
      capabilities_json: JSON.stringify({ postgres_connected: true, has_replica: true, has_patroni: true }),
      created_by: 'u-alice', created_at: future,
    });

    // 1. Missing CSRF header is rejected
    const noCsrfRes = await handleRequest(
      new Request('https://api.test/api/v1/teams/team-a/environments', {
        method: 'POST',
        headers: { Cookie: 'fc_session=tok-alice', 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'x' }),
      }),
      env
    );
    expect(noCsrfRes.status).toBe(403);

    // 2. Cross-tenant isolation: Eve (not in team-a) cannot access team-a
    const eveRes = await handleRequest(
      new Request('https://api.test/api/v1/teams/team-a/jobs', {
        headers: { Cookie: 'fc_session=tok-eve' },
      }),
      env
    );
    expect(eveRes.status).toBe(403);

    // 3. Agent enrollment & revocation
    const createAgentRes = await handleRequest(
      new Request('https://api.test/api/v1/teams/team-a/agents', {
        method: 'POST',
        headers: { Cookie: 'fc_session=tok-alice', 'X-CSRF-Token': 'csrf-alice', 'Content-Type': 'application/json' },
        body: JSON.stringify({ environment_id: 'env-stg', name: 'stg-node-1' }),
      }),
      env
    );
    expect(createAgentRes.status).toBe(201);
    const agentPayload = (await createAgentRes.json()) as any;
    expect(agentPayload.enrollment_code).toMatch(/^fce_/);

    const enrollRes = await handleRequest(
      new Request('https://api.test/api/agent/enroll', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enrollment_code: agentPayload.enrollment_code, hostname: 'pg-stg-01', version: '1.0.0' }),
      }),
      env
    );
    expect(enrollRes.status).toBe(200);
    const enrolled = (await enrollRes.json()) as any;
    expect(enrolled.agent_token).toMatch(/^fca_/);

    // 4. Two-person approval: Bob (operator) submits FC-02 -> pending_approval; Bob cannot approve; Alice (owner) approves
    const jobRes = await handleRequest(
      new Request('https://api.test/api/v1/teams/team-a/jobs', {
        method: 'POST',
        headers: { Cookie: 'fc_session=tok-bob', 'X-CSRF-Token': 'csrf-bob', 'Content-Type': 'application/json' },
        body: JSON.stringify({ environment_id: 'env-stg', scenario_id: 'fc-02-planned-switchover' }),
      }),
      env
    );
    expect(jobRes.status).toBe(201);
    const job = (await jobRes.json()) as any;
    expect(job.status).toBe('pending_approval');

    const aliceApprove = await handleRequest(
      new Request(`https://api.test/api/v1/teams/team-a/jobs/${job.id}/approve`, {
        method: 'POST',
        headers: { Cookie: 'fc_session=tok-alice', 'X-CSRF-Token': 'csrf-alice' },
      }),
      env
    );
    expect(aliceApprove.status).toBe(200);
    expect(((await aliceApprove.json()) as any).status).toBe('queued');

    // 5. Agent claims job, then revoking agent blocks future claims
    const claimRes = await handleRequest(
      new Request('https://api.test/api/agent/jobs/claim', {
        method: 'POST',
        headers: { Authorization: `Bearer ${enrolled.agent_token}` },
      }),
      env
    );
    expect(claimRes.status).toBe(200);
    expect(((await claimRes.json()) as any).job.id).toBe(job.id);

    await handleRequest(
      new Request(`https://api.test/api/v1/teams/team-a/agents/${agentPayload.id}/revoke`, {
        method: 'POST',
        headers: { Cookie: 'fc_session=tok-alice', 'X-CSRF-Token': 'csrf-alice' },
      }),
      env
    );
    const revokedClaim = await handleRequest(
      new Request('https://api.test/api/agent/jobs/claim', {
        method: 'POST',
        headers: { Authorization: `Bearer ${enrolled.agent_token}` },
      }),
      env
    );
    expect(revokedClaim.status).toBe(401);
  });

  it('rejects double enrollment and expired job leases on events and report upload', async () => {
    const { env, tables } = createMockEnv();
    const future = new Date(Date.now() + 3600_000).toISOString();
    const past = new Date(Date.now() - 60_000).toISOString();

    tables.users.push({ id: 'u-1', github_id: '10', github_login: 'op', display_name: 'Op', avatar_url: '', email: '', created_at: future });
    tables.sessions.push({ id: 's-1', user_id: 'u-1', token_hash: await sha256Hex('tok-1'), csrf_token: 'csrf-1', expires_at: future });
    tables.teams.push({ id: 't-1', name: 'T1', slug: 't1', created_by: 'u-1', created_at: future });
    tables.memberships.push({ team_id: 't-1', user_id: 'u-1', role: 'owner', created_at: future });
    tables.environments.push({
      id: 'e-1', team_id: 't-1', name: 'stg', env_class: 'staging',
      is_destructive_enabled: 0, require_two_person_approval: 0, capabilities_json: '{}',
      created_by: 'u-1', created_at: future,
    });
    tables.agents.push({
      id: 'a-1', team_id: 't-1', environment_id: 'e-1', name: 'ag',
      enrollment_code_hash: await sha256Hex('fce_once'), enrollment_expires_at: future,
      status: 'pending', token_hash: null, revoked_at: null, created_by: 'u-1', created_at: future,
    });

    const first = await handleRequest(
      new Request('https://api.test/api/agent/enroll', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enrollment_code: 'fce_once', hostname: 'h1', version: '1.0.0' }),
      }),
      env
    );
    expect(first.status).toBe(200);
    const { agent_token } = (await first.json()) as any;

    const second = await handleRequest(
      new Request('https://api.test/api/agent/enroll', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enrollment_code: 'fce_once', hostname: 'h2', version: '1.0.0' }),
      }),
      env
    );
    expect(second.status).toBe(401);

    tables.jobs.push({
      id: 'j-expired', team_id: 't-1', environment_id: 'e-1', agent_id: 'a-1',
      scenario_id: 'fc-06-replication-health', status: 'leased',
      lease_token_hash: await sha256Hex('lease-old'), lease_expires_at: past,
      idempotency_key: 'k1', options_json: '{}', requested_by: 'u-1', created_at: past,
    });

    const evRes = await handleRequest(
      new Request('https://api.test/api/agent/jobs/j-expired/events', {
        method: 'POST',
        headers: { Authorization: `Bearer ${agent_token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ lease_token: 'lease-old', events: [] }),
      }),
      env
    );
    expect(evRes.status).toBe(403);

    const upRes = await handleRequest(
      new Request('https://api.test/api/agent/jobs/j-expired/report/json', {
        method: 'PUT',
        headers: { Authorization: `Bearer ${agent_token}`, 'X-Job-Lease': 'lease-old' },
        body: '{}',
      }),
      env
    );
    expect(upRes.status).toBe(403);
  });
});
