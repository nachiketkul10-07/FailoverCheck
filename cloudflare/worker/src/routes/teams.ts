import { Env, HttpError, jsonResponse, TeamRole } from '../types';
import { requireSession } from '../auth/session';
import { requireTeamRole } from '../auth/rbac';
import { randomToken, sha256Hex } from '../security/crypto';
import {
  getFreeTierCaps,
  reconcileD1Usage,
  reserveD1Writes,
  reserveGlobalD1Writes,
} from '../security/quotas';

export async function recordAudit(
  db: D1Database,
  teamId: string,
  actorUserId: string | null,
  actorAgentId: string | null,
  action: string,
  targetType: string,
  targetId: string,
  metadata: Record<string, unknown> = {}
): Promise<void> {
  await db
    .prepare(
      'INSERT INTO audit_logs (team_id, actor_user_id, actor_agent_id, action, target_type, target_id, metadata_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    )
    .bind(
      teamId,
      actorUserId,
      actorAgentId,
      action,
      targetType,
      targetId,
      JSON.stringify(metadata),
      new Date().toISOString()
    )
    .run();
}

export async function handleTeamRoutes(req: Request, env: Env, url: URL): Promise<Response | null> {
  const path = url.pathname;

  if (req.method === 'POST' && path === '/api/v1/teams') {
    const sess = await requireSession(req, env);
    const body = (await req.json()) as { name?: string };
    const name = (body.name || '').trim();
    if (name.length < 2 || name.length > 64) {
      throw new HttpError(400, 'invalid_team_name', 'Team name must be 2-64 characters');
    }
    const release = await reserveGlobalD1Writes(env, 3);
    const slugBase = name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '') || 'team';
    const slug = `${slugBase}-${randomToken(3)}`;
    const teamId = crypto.randomUUID();
    const now = new Date().toISOString();

    try {
      await env.DB.batch([
        env.DB.prepare('INSERT INTO teams (id, name, slug, created_by, created_at) VALUES (?, ?, ?, ?, ?)').bind(
          teamId,
          name,
          slug,
          sess.user.id,
          now
        ),
        env.DB.prepare('INSERT INTO memberships (team_id, user_id, role, created_at) VALUES (?, ?, ?, ?)').bind(
          teamId,
          sess.user.id,
          'owner',
          now
        ),
        env.DB.prepare(
          'INSERT INTO audit_logs (team_id, actor_user_id, actor_agent_id, action, target_type, target_id, metadata_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
        ).bind(teamId, sess.user.id, null, 'team.created', 'team', teamId, JSON.stringify({ name }), now),
      ]);
    } catch (err) {
      await release();
      throw err;
    }

    return jsonResponse({ id: teamId, name, slug, role: 'owner', created_at: now }, 201);
  }

  if (req.method === 'POST' && path === '/api/v1/invitations/accept') {
    const sess = await requireSession(req, env);
    const body = (await req.json()) as { token?: string };
    const rawToken = (body.token || '').trim();
    if (!rawToken) {
      throw new HttpError(400, 'invalid_invitation', 'Invitation token is required');
    }
    const tokenHash = await sha256Hex(rawToken);
    const inv = await env.DB.prepare(
      'SELECT id, team_id, role, invited_email, expires_at, accepted_at, revoked_at FROM invitations WHERE token_hash = ?'
    )
      .bind(tokenHash)
      .first<{
        id: string;
        team_id: string;
        role: TeamRole;
        invited_email: string;
        expires_at: string;
        accepted_at: string | null;
        revoked_at: string | null;
      }>();

    if (!inv || inv.revoked_at) {
      throw new HttpError(404, 'invitation_not_found', 'Invitation not found or revoked');
    }
    if (inv.accepted_at) {
      throw new HttpError(409, 'invitation_already_used', 'Invitation has already been accepted');
    }
    if (Date.parse(inv.expires_at) <= Date.now()) {
      throw new HttpError(410, 'invitation_expired', 'Invitation has expired');
    }

    await reserveD1Writes(env, inv.team_id, 3);
    const now = new Date().toISOString();
    const attemptToken = crypto.randomUUID();

    // Single atomic D1 batch transaction: conditional invitation consume + conditional membership + conditional audit
    const batchResults = await env.DB.batch([
      env.DB.prepare(
        `UPDATE invitations
         SET accepted_by = ?, accepted_at = ?, acceptance_token = ?
         WHERE id = ? AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > ?`
      ).bind(sess.user.id, now, attemptToken, inv.id, now),
      env.DB.prepare(
        `INSERT INTO memberships (team_id, user_id, role, created_at)
         SELECT ?, ?, ?, ?
         WHERE EXISTS (SELECT 1 FROM invitations WHERE id = ? AND acceptance_token = ?)
         ON CONFLICT (team_id, user_id) DO NOTHING`
      ).bind(inv.team_id, sess.user.id, inv.role, now, inv.id, attemptToken),
      env.DB.prepare(
        `INSERT INTO audit_logs (team_id, actor_user_id, actor_agent_id, action, target_type, target_id, metadata_json, created_at)
         SELECT ?, ?, ?, ?, ?, ?, ?, ?
         WHERE EXISTS (SELECT 1 FROM invitations WHERE id = ? AND acceptance_token = ?)`
      ).bind(
        inv.team_id,
        sess.user.id,
        null,
        'invitation.accepted',
        'invitation',
        inv.id,
        JSON.stringify({ role: inv.role }),
        now,
        inv.id,
        attemptToken
      ),
    ]);

    if (!batchResults[0]?.meta?.changes) {
      await reconcileD1Usage(env.DB, inv.team_id, { d1WritesDelta: -3 });
      throw new HttpError(409, 'invitation_already_used', 'Invitation has already been accepted or expired');
    }
    return jsonResponse({ team_id: inv.team_id, role: inv.role, status: 'accepted' });
  }

  const m = path.match(/^\/api\/v1\/teams\/([^/]+)(?:\/(.+))?$/);
  if (!m) return null;
  const teamId = m[1];
  const sub = m[2] || '';

  const sess = await requireSession(req, env);

  if (req.method === 'GET' && sub === '') {
    const role = await requireTeamRole(env.DB, sess.user.id, teamId, 'viewer');
    const team = await env.DB.prepare('SELECT id, name, slug, created_at FROM teams WHERE id = ?')
      .bind(teamId)
      .first();
    if (!team) throw new HttpError(404, 'team_not_found', 'Team not found');
    return jsonResponse({ ...team, role });
  }

  if (req.method === 'GET' && sub === 'members') {
    await requireTeamRole(env.DB, sess.user.id, teamId, 'viewer');
    const res = await env.DB.prepare(
      `SELECT u.id, u.github_login, u.display_name, u.avatar_url, m.role, m.created_at
       FROM memberships m
       JOIN users u ON u.id = m.user_id
       WHERE m.team_id = ?
       ORDER BY m.created_at ASC`
    )
      .bind(teamId)
      .all();
    return jsonResponse({ members: res.results || [] });
  }

  const memberMatch = sub.match(/^members\/([^/]+)$/);
  if (memberMatch && req.method === 'PATCH') {
    await requireTeamRole(env.DB, sess.user.id, teamId, 'admin');
    await reserveD1Writes(env, teamId, 2);
    const targetUserId = memberMatch[1];
    const body = (await req.json()) as { role?: TeamRole };
    if (!body.role || !['admin', 'operator', 'viewer'].includes(body.role)) {
      throw new HttpError(400, 'invalid_role', 'Role must be admin, operator, or viewer');
    }
    const target = await env.DB.prepare('SELECT role FROM memberships WHERE team_id = ? AND user_id = ?')
      .bind(teamId, targetUserId)
      .first<{ role: TeamRole }>();
    if (!target) throw new HttpError(404, 'member_not_found', 'Member not found');
    if (target.role === 'owner') {
      throw new HttpError(403, 'cannot_demote_owner', 'Workspace owner role cannot be modified');
    }
    await env.DB.prepare('UPDATE memberships SET role = ? WHERE team_id = ? AND user_id = ?')
      .bind(body.role, teamId, targetUserId)
      .run();
    await recordAudit(env.DB, teamId, sess.user.id, null, 'member.role_updated', 'user', targetUserId, {
      role: body.role,
    });
    return jsonResponse({ user_id: targetUserId, role: body.role });
  }

  if (req.method === 'GET' && sub === 'invitations') {
    await requireTeamRole(env.DB, sess.user.id, teamId, 'admin');
    const res = await env.DB.prepare(
      'SELECT id, role, invited_email, expires_at, accepted_at, revoked_at, created_at FROM invitations WHERE team_id = ? ORDER BY created_at DESC LIMIT 50'
    )
      .bind(teamId)
      .all();
    return jsonResponse({ invitations: res.results || [] });
  }

  if (req.method === 'POST' && sub === 'invitations') {
    await requireTeamRole(env.DB, sess.user.id, teamId, 'admin');
    await reserveD1Writes(env, teamId, 2);
    const body = (await req.json()) as { role?: 'admin' | 'operator' | 'viewer'; expires_hours?: number; email?: string };
    const role = body.role || 'operator';
    if (!['admin', 'operator', 'viewer'].includes(role)) {
      throw new HttpError(400, 'invalid_role', 'Invitation role must be admin, operator, or viewer');
    }
    const hours = Math.min(Math.max(Number(body.expires_hours) || 48, 1), 168);
    const rawToken = randomToken(24);
    const tokenHash = await sha256Hex(rawToken);
    const invId = crypto.randomUUID();
    const now = new Date();
    const expiresAt = new Date(now.getTime() + hours * 3600 * 1000).toISOString();

    await env.DB.prepare(
      'INSERT INTO invitations (id, team_id, token_hash, role, invited_email, created_by, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    )
      .bind(invId, teamId, tokenHash, role, (body.email || '').trim(), sess.user.id, expiresAt, now.toISOString())
      .run();

    await recordAudit(env.DB, teamId, sess.user.id, null, 'invitation.created', 'invitation', invId, { role });
    return jsonResponse({ id: invId, token: rawToken, role, expires_at: expiresAt }, 201);
  }

  if (req.method === 'GET' && sub === 'audit') {
    await requireTeamRole(env.DB, sess.user.id, teamId, 'viewer');
    const res = await env.DB.prepare(
      'SELECT id, actor_user_id, actor_agent_id, action, target_type, target_id, metadata_json, created_at FROM audit_logs WHERE team_id = ? ORDER BY id DESC LIMIT 100'
    )
      .bind(teamId)
      .all();
    return jsonResponse({ events: res.results || [] });
  }

  if (req.method === 'GET' && sub === 'usage') {
    await requireTeamRole(env.DB, sess.user.id, teamId, 'viewer');
    const counters = await env.DB.prepare(
      'SELECT period_day, worker_requests, d1_writes FROM usage_counters WHERE team_id = ? ORDER BY period_day DESC LIMIT 30'
    )
      .bind(teamId)
      .all();
    const artRow = await env.DB.prepare(
      'SELECT COALESCE(SUM(size_bytes), 0) AS team_bytes, COUNT(DISTINCT job_id) AS report_count FROM report_artifacts WHERE team_id = ?'
    )
      .bind(teamId)
      .first<{ team_bytes: number; report_count: number }>();

    return jsonResponse({
      caps: getFreeTierCaps(env),
      team_d1_artifact_bytes: Number(artRow?.team_bytes ?? 0),
      team_report_count: Number(artRow?.report_count ?? 0),
      artifact_store: 'd1_bounded',
      daily_counters: counters.results || [],
    });
  }

  return null;
}
