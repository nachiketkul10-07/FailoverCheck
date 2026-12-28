import { Env, HttpError, jsonResponse } from '../types';
import { requireSession } from '../auth/session';
import { requireTeamRole } from '../auth/rbac';
import { randomToken, sha256Hex } from '../security/crypto';
import { recordAudit } from './teams';
import { reserveD1Writes } from '../security/quotas';

export async function handleAgentAdminRoutes(req: Request, env: Env, url: URL): Promise<Response | null> {
  const m = url.pathname.match(/^\/api\/v1\/teams\/([^/]+)\/agents(?:\/([^/]+))?(?:\/(.+))?$/);
  if (!m) return null;
  const [, teamId, agentId, sub] = m;

  const sess = await requireSession(req, env);

  if (req.method === 'GET' && !agentId) {
    await requireTeamRole(env.DB, sess.user.id, teamId, 'viewer');
    const res = await env.DB.prepare(
      `SELECT id, team_id, environment_id, name, status, version, hostname, os_arch,
              capabilities_json, last_seen_at, revoked_at, created_at
       FROM agents
       WHERE team_id = ?
       ORDER BY created_at DESC`
    )
      .bind(teamId)
      .all();
    const nowMs = Date.now();
    const agents = (res.results || []).map((row) => {
      const r = row as Record<string, unknown>;
      const lastSeenMs = typeof r.last_seen_at === 'string' ? Date.parse(r.last_seen_at) : NaN;
      const isStale = r.status === 'online' && (!Number.isFinite(lastSeenMs) || nowMs - lastSeenMs > 120_000);
      return isStale ? { ...r, status: 'offline' } : r;
    });
    return jsonResponse({ agents });
  }

  if (req.method === 'POST' && !agentId) {
    await requireTeamRole(env.DB, sess.user.id, teamId, 'admin');
    await reserveD1Writes(env, teamId, 2);
    const body = (await req.json()) as { environment_id?: string; name?: string };
    const envId = (body.environment_id || '').trim();
    const name = (body.name || '').trim();
    if (!envId || name.length < 2 || name.length > 64) {
      throw new HttpError(400, 'invalid_agent_request', 'environment_id and name (2-64 chars) are required');
    }

    const envRow = await env.DB.prepare('SELECT id FROM environments WHERE id = ? AND team_id = ?')
      .bind(envId, teamId)
      .first();
    if (!envRow) {
      throw new HttpError(404, 'environment_not_found', 'Environment not found in this workspace');
    }

    const enrollmentCode = `fce_${randomToken(24)}`;
    const codeHash = await sha256Hex(enrollmentCode);
    const id = crypto.randomUUID();
    const now = new Date();
    const expiresAt = new Date(now.getTime() + 24 * 3600 * 1000).toISOString();

    await env.DB.prepare(
      `INSERT INTO agents (id, team_id, environment_id, name, enrollment_code_hash, enrollment_expires_at, status, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?)`
    )
      .bind(id, teamId, envId, name, codeHash, expiresAt, sess.user.id, now.toISOString())
      .run();

    await recordAudit(env.DB, teamId, sess.user.id, null, 'agent.enrollment_created', 'agent', id, {
      environment_id: envId,
      name,
    });

    return jsonResponse(
      {
        id,
        team_id: teamId,
        environment_id: envId,
        name,
        enrollment_code: enrollmentCode,
        enrollment_expires_at: expiresAt,
      },
      201
    );
  }

  if (agentId && req.method === 'POST' && sub === 'rotate-token') {
    await requireTeamRole(env.DB, sess.user.id, teamId, 'admin');
    await reserveD1Writes(env, teamId, 2);
    const existing = await env.DB.prepare('SELECT id, revoked_at FROM agents WHERE id = ? AND team_id = ?')
      .bind(agentId, teamId)
      .first<{ id: string; revoked_at: string | null }>();
    if (!existing) throw new HttpError(404, 'agent_not_found', 'Agent not found');
    if (existing.revoked_at) throw new HttpError(409, 'agent_revoked', 'Cannot rotate a revoked agent');

    const enrollmentCode = `fce_${randomToken(24)}`;
    const codeHash = await sha256Hex(enrollmentCode);
    const expiresAt = new Date(Date.now() + 24 * 3600 * 1000).toISOString();

    await env.DB.prepare(
      'UPDATE agents SET enrollment_code_hash = ?, enrollment_expires_at = ?, token_hash = NULL WHERE id = ? AND team_id = ?'
    )
      .bind(codeHash, expiresAt, agentId, teamId)
      .run();

    await recordAudit(env.DB, teamId, sess.user.id, null, 'agent.token_rotated', 'agent', agentId, {});
    return jsonResponse({ id: agentId, enrollment_code: enrollmentCode, enrollment_expires_at: expiresAt });
  }

  if (agentId && req.method === 'POST' && sub === 'revoke') {
    await requireTeamRole(env.DB, sess.user.id, teamId, 'admin');
    await reserveD1Writes(env, teamId, 2);
    const now = new Date().toISOString();
    const res = await env.DB.prepare(
      "UPDATE agents SET status = 'revoked', revoked_at = ?, token_hash = NULL, enrollment_code_hash = NULL WHERE id = ? AND team_id = ?"
    )
      .bind(now, agentId, teamId)
      .run();
    if (!res.meta.changes) throw new HttpError(404, 'agent_not_found', 'Agent not found');
    await recordAudit(env.DB, teamId, sess.user.id, null, 'agent.revoked', 'agent', agentId, {});
    return jsonResponse({ id: agentId, status: 'revoked', revoked_at: now });
  }

  return null;
}
