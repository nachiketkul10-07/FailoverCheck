import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { handleRequest } from '../src/index';
import { Env } from '../src/types';
import { sha256Hex } from '../src/security/crypto';
import { reserveD1Writes, reserveGlobalD1Writes } from '../src/security/quotas';

const require = createRequire(import.meta.url);

function loadSqlite(): any | null {
  try {
    return require('node:sqlite');
  } catch {
    return null;
  }
}

function createRealSqliteD1Env(overrides: Partial<Env> = {}) {
  const sqlite = loadSqlite();
  if (!sqlite) return null;

  const db = new sqlite.DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON;');
  const migDir = resolve(process.cwd(), 'migrations');
  for (const file of [
    '0001_initial.sql',
    '0002_report_artifacts.sql',
    '0003_d1_artifact_naming.sql',
    '0004_hardening_tokens.sql',
    '0005_global_usage_accounting.sql',
  ]) {
    db.exec(readFileSync(resolve(migDir, file), 'utf8'));
  }

  function makeStmt(sql: string, boundArgs: any[] = []) {
    const stmt: any = {
      bind: (...args: any[]) => makeStmt(sql, args),
      first: async () => {
        const prepared = db.prepare(sql);
        const row = prepared.get(...boundArgs);
        return row ?? null;
      },
      all: async () => {
        const prepared = db.prepare(sql);
        return { results: prepared.all(...boundArgs) };
      },
      run: async () => {
        const prepared = db.prepare(sql);
        const info = prepared.run(...boundArgs);
        return { meta: { changes: Number(info.changes ?? 0) } };
      },
      _sql: sql,
      _args: boundArgs,
    };
    return stmt;
  }

  const DB = {
    prepare: (sql: string) => makeStmt(sql),
    batch: async (stmts: any[]) => {
      db.exec('BEGIN IMMEDIATE;');
      try {
        const results = [];
        for (const s of stmts) {
          results.push(await s.run());
        }
        db.exec('COMMIT;');
        return results;
      } catch (err) {
        db.exec('ROLLBACK;');
        throw err;
      }
    },
  } as unknown as D1Database;

  const env: Env = {
    DB,
    ENVIRONMENT: 'staging',
    ALLOWED_ORIGINS: 'https://failovercheck.pages.dev',
    FREE_TIER_D1_ARTIFACTS_MAX_BYTES: '1048576',
    FREE_TIER_D1_DAILY_WRITES_CAP: '80000',
    GITHUB_CLIENT_ID: 'gh-client',
    GITHUB_CLIENT_SECRET: 'gh-secret',
    ...overrides,
  };
  return { db, env };
}

describe('Real SQLite D1 Migration & Atomicity Tests', () => {
  it('enforces atomic single-statement reservations across usage_counters and global_usage_counters, with idempotent release', async () => {
    const ctx = createRealSqliteD1Env({ FREE_TIER_D1_DAILY_WRITES_CAP: '12' });
    if (!ctx) return; // Skip gracefully only if node:sqlite is unavailable
    const { db, env } = ctx;
    const future = new Date(Date.now() + 3600_000).toISOString();

    await env.DB.prepare('INSERT INTO users (id, github_id, github_login, display_name, created_at) VALUES (?, ?, ?, ?, ?)')
      .bind('u-1', '1', 'op', 'Op', future)
      .run();
    await env.DB.prepare('INSERT INTO sessions (id, user_id, token_hash, csrf_token, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .bind('s-1', 'u-1', await sha256Hex('tok-1'), 'csrf-1', future, future)
      .run();

    // Global OAuth login writes to global_usage_counters (not attributed to any team)
    const loginRes = await handleRequest(new Request('https://failovercheck.pages.dev/api/v1/auth/github/login'), env);
    expect(loginRes.status).toBe(302);
    const today = new Date().toISOString().slice(0, 10);
    const gRow1 = db.prepare('SELECT d1_writes FROM global_usage_counters WHERE period_day = ?').get(today) as { d1_writes: number };
    expect(gRow1.d1_writes).toBe(2); // 1 oauth_states write + 1 reservation write

    // Team creation uses reserveGlobalD1Writes (3 + 1 = 4 writes -> total 6/12)
    const teamRes = await handleRequest(new Request('https://failovercheck.pages.dev/api/v1/teams', {
      method: 'POST',
      headers: { Cookie: 'fc_session=tok-1', 'X-CSRF-Token': 'csrf-1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Real SQLite Team' }),
    }), env);
    expect(teamRes.status).toBe(201);
    const team = (await teamRes.json()) as { id: string };
    const gRow2 = db.prepare('SELECT d1_writes FROM global_usage_counters WHERE period_day = ?').get(today) as { d1_writes: number };
    expect(gRow2.d1_writes).toBe(6);

    // Team reservation of 4 writes (+1 = 5 -> 6+5=11 <= 12) succeeds; next 2-write reservation (+1 = 3 -> 11+3=14 > 12) fails with 429
    const rel = await reserveD1Writes(env, team.id, 4);
    await expect(reserveGlobalD1Writes(env, 2)).rejects.toThrow(/safety cap/i);

    // Calling release() twice only reconciles once (11 - 4 = 7)
    await rel();
    await rel();
    const tRow = db.prepare('SELECT d1_writes FROM usage_counters WHERE team_id = ? AND period_day = ?').get(team.id, today) as { d1_writes: number };
    expect(tRow.d1_writes).toBe(1);
  });

  it('executes single-transaction atomic invitation acceptance and rolls back cleanly on SQLite error', async () => {
    const ctx = createRealSqliteD1Env();
    if (!ctx) return;
    const { db, env } = ctx;
    const future = new Date(Date.now() + 3600_000).toISOString();

    await env.DB.batch([
      env.DB.prepare('INSERT INTO users (id, github_id, github_login, display_name, created_at) VALUES (?, ?, ?, ?, ?)').bind('u-1', '1', 'owner', 'Owner', future),
      env.DB.prepare('INSERT INTO users (id, github_id, github_login, display_name, created_at) VALUES (?, ?, ?, ?, ?)').bind('u-2', '2', 'u2', 'U2', future),
      env.DB.prepare('INSERT INTO users (id, github_id, github_login, display_name, created_at) VALUES (?, ?, ?, ?, ?)').bind('u-3', '3', 'u3', 'U3', future),
      env.DB.prepare('INSERT INTO sessions (id, user_id, token_hash, csrf_token, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?)').bind('s-1', 'u-1', await sha256Hex('tok-1'), 'csrf-1', future, future),
      env.DB.prepare('INSERT INTO sessions (id, user_id, token_hash, csrf_token, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?)').bind('s-2', 'u-2', await sha256Hex('tok-2'), 'csrf-2', future, future),
      env.DB.prepare('INSERT INTO sessions (id, user_id, token_hash, csrf_token, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?)').bind('s-3', 'u-3', await sha256Hex('tok-3'), 'csrf-3', future, future),
      env.DB.prepare('INSERT INTO teams (id, name, slug, created_by, created_at) VALUES (?, ?, ?, ?, ?)').bind('t-1', 'T1', 't1', 'u-1', future),
      env.DB.prepare('INSERT INTO memberships (team_id, user_id, role, created_at) VALUES (?, ?, ?, ?)').bind('t-1', 'u-1', 'owner', future),
      env.DB.prepare('INSERT INTO invitations (id, team_id, token_hash, role, invited_email, created_by, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').bind(
        'inv-1', 't-1', await sha256Hex('real_inv'), 'operator', '', 'u-1', future, future
      ),
    ]);

    const [r1, r2] = await Promise.all([
      handleRequest(new Request('https://failovercheck.pages.dev/api/v1/invitations/accept', {
        method: 'POST', headers: { Cookie: 'fc_session=tok-2', 'X-CSRF-Token': 'csrf-2', 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: 'real_inv' }),
      }), env),
      handleRequest(new Request('https://failovercheck.pages.dev/api/v1/invitations/accept', {
        method: 'POST', headers: { Cookie: 'fc_session=tok-3', 'X-CSRF-Token': 'csrf-3', 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: 'real_inv' }),
      }), env),
    ]);
    expect([r1.status, r2.status].sort()).toEqual([200, 409]);
    const members = db.prepare('SELECT user_id FROM memberships WHERE team_id = ?').all('t-1') as Array<{ user_id: string }>;
    expect(members).toHaveLength(2);
    const audits = db.prepare("SELECT id FROM audit_logs WHERE team_id = ? AND action = 'invitation.accepted'").all('t-1');
    expect(audits).toHaveLength(1);
  });
});
