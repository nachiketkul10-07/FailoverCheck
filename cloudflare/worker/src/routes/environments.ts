import { AgentCapabilities, Env, HttpError, jsonResponse } from '../types';
import { requireSession } from '../auth/session';
import { requireTeamRole } from '../auth/rbac';
import { evaluateScenarioSupport, SCENARIO_CATALOG } from '../jobs/scenarios';
import { recordAudit } from './teams';
import { enforceD1DailyWriteCap, recordUsage } from '../security/quotas';

export async function handleEnvironmentRoutes(req: Request, env: Env, url: URL): Promise<Response | null> {
  const m = url.pathname.match(/^\/api\/v1\/teams\/([^/]+)\/environments(?:\/([^/]+))?(?:\/(.+))?$/);
  if (!m) return null;
  const [, teamId, envId, sub] = m;

  const sess = await requireSession(req, env);

  if (req.method === 'GET' && !envId) {
    await requireTeamRole(env.DB, sess.user.id, teamId, 'viewer');
    const res = await env.DB.prepare(
      'SELECT id, team_id, name, env_class, is_destructive_enabled, require_two_person_approval, pg_topology_type, capabilities_json, discovered_topology_json, last_discovered_at, created_at FROM environments WHERE team_id = ? ORDER BY created_at DESC'
    )
      .bind(teamId)
      .all();
    return jsonResponse({ environments: res.results || [] });
  }

  if (req.method === 'POST' && !envId) {
    await requireTeamRole(env.DB, sess.user.id, teamId, 'admin');
    await enforceD1DailyWriteCap(env);
    const body = (await req.json()) as {
      name?: string;
      env_class?: 'staging' | 'dev' | 'production';
      is_destructive_enabled?: boolean;
      require_two_person_approval?: boolean;
    };
    const name = (body.name || '').trim();
    if (name.length < 2 || name.length > 64) {
      throw new HttpError(400, 'invalid_env_name', 'Environment name must be 2-64 characters');
    }
    const envClass = body.env_class || 'staging';
    if (!['staging', 'dev', 'production'].includes(envClass)) {
      throw new HttpError(400, 'invalid_env_class', 'env_class must be staging, dev, or production');
    }
    // Production never allows destructive tests by default
    const destructiveEnabled = envClass === 'production' ? 0 : body.is_destructive_enabled ? 1 : 0;
    const twoPerson = body.require_two_person_approval === false ? 0 : 1;
    const id = crypto.randomUUID();
    const now = new Date().toISOString();

    await env.DB.prepare(
      `INSERT INTO environments (id, team_id, name, env_class, is_destructive_enabled, require_two_person_approval, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
      .bind(id, teamId, name, envClass, destructiveEnabled, twoPerson, sess.user.id, now)
      .run();

    await recordAudit(env.DB, teamId, sess.user.id, null, 'environment.created', 'environment', id, {
      name,
      env_class: envClass,
      is_destructive_enabled: Boolean(destructiveEnabled),
    });
    await recordUsage(env.DB, teamId, { workerRequests: 1, d1Writes: 2 });

    return jsonResponse(
      {
        id,
        team_id: teamId,
        name,
        env_class: envClass,
        is_destructive_enabled: Boolean(destructiveEnabled),
        require_two_person_approval: Boolean(twoPerson),
        created_at: now,
      },
      201
    );
  }

  if (envId && req.method === 'PATCH' && !sub) {
    await requireTeamRole(env.DB, sess.user.id, teamId, 'admin');
    await enforceD1DailyWriteCap(env);
    const existing = await env.DB.prepare(
      'SELECT id, env_class FROM environments WHERE id = ? AND team_id = ?'
    )
      .bind(envId, teamId)
      .first<{ id: string; env_class: string }>();
    if (!existing) throw new HttpError(404, 'environment_not_found', 'Environment not found');

    const body = (await req.json()) as {
      is_destructive_enabled?: boolean;
      require_two_person_approval?: boolean;
    };
    const destructive = existing.env_class === 'production' ? 0 : body.is_destructive_enabled ? 1 : 0;
    const twoPerson = body.require_two_person_approval === false ? 0 : 1;

    await env.DB.prepare(
      'UPDATE environments SET is_destructive_enabled = ?, require_two_person_approval = ? WHERE id = ? AND team_id = ?'
    )
      .bind(destructive, twoPerson, envId, teamId)
      .run();
    await recordAudit(env.DB, teamId, sess.user.id, null, 'environment.updated', 'environment', envId, {
      is_destructive_enabled: Boolean(destructive),
      require_two_person_approval: Boolean(twoPerson),
    });
    await recordUsage(env.DB, teamId, { workerRequests: 1, d1Writes: 2 });
    return jsonResponse({ id: envId, is_destructive_enabled: Boolean(destructive), require_two_person_approval: Boolean(twoPerson) });
  }

  if (envId && req.method === 'GET' && sub === 'scenarios') {
    await requireTeamRole(env.DB, sess.user.id, teamId, 'viewer');
    const envRow = await env.DB.prepare(
      'SELECT id, env_class, is_destructive_enabled, capabilities_json FROM environments WHERE id = ? AND team_id = ?'
    )
      .bind(envId, teamId)
      .first<{ id: string; env_class: string; is_destructive_enabled: number; capabilities_json: string }>();
    if (!envRow) throw new HttpError(404, 'environment_not_found', 'Environment not found');

    let caps: Partial<AgentCapabilities> = {};
    try {
      caps = JSON.parse(envRow.capabilities_json || '{}');
    } catch {
      caps = {};
    }

    const matrix = SCENARIO_CATALOG.map((sc) => {
      const evalRes = evaluateScenarioSupport(
        sc,
        envRow.env_class,
        Boolean(envRow.is_destructive_enabled),
        caps
      );
      return { ...sc, supported: evalRes.supported, support_reason: evalRes.reason };
    });
    return jsonResponse({ environment_id: envId, capabilities: caps, scenarios: matrix });
  }

  return null;
}
