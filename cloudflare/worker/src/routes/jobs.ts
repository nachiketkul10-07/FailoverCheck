import { AgentCapabilities, Env, HttpError, jsonResponse } from '../types';
import { requireSession } from '../auth/session';
import { requireTeamRole } from '../auth/rbac';
import { evaluateScenarioSupport, SCENARIO_CATALOG } from '../jobs/scenarios';
import { recordAudit } from './teams';
import { deleteJobArtifactsAndMeasure, reconcileD1Usage, reserveD1Writes } from '../security/quotas';

export async function handleJobAndReportRoutes(req: Request, env: Env, url: URL): Promise<Response | null> {
  const path = url.pathname;

  // Report comparison endpoint
  const cmpMatch = path.match(/^\/api\/v1\/teams\/([^/]+)\/reports\/compare$/);
  if (cmpMatch && req.method === 'GET') {
    const teamId = cmpMatch[1];
    const sess = await requireSession(req, env);
    await requireTeamRole(env.DB, sess.user.id, teamId, 'viewer');

    const a = url.searchParams.get('a') || '';
    const b = url.searchParams.get('b') || '';
    if (!a || !b) {
      throw new HttpError(400, 'missing_report_ids', 'Query parameters a and b are required');
    }

    const repA = await env.DB.prepare('SELECT * FROM reports WHERE id = ? AND team_id = ?').bind(a, teamId).first<any>();
    const repB = await env.DB.prepare('SELECT * FROM reports WHERE id = ? AND team_id = ?').bind(b, teamId).first<any>();
    if (!repA || !repB) {
      throw new HttpError(404, 'report_not_found', 'One or both reports were not found in this team');
    }

    const rtoDeltaMs =
      repA.rto_ms !== null && repB.rto_ms !== null ? Number(repB.rto_ms) - Number(repA.rto_ms) : null;
    const availDeltaPct =
      repA.availability_pct !== null && repB.availability_pct !== null
        ? Number(repB.availability_pct) - Number(repA.availability_pct)
        : null;

    return jsonResponse({
      baseline: repA,
      candidate: repB,
      delta: {
        rto_ms: rtoDeltaMs,
        availability_pct: availDeltaPct,
        regression_detected:
          (rtoDeltaMs !== null && rtoDeltaMs > 500) ||
          (availDeltaPct !== null && availDeltaPct < -1.0) ||
          (repA.outcome === 'passed' && repB.outcome !== 'passed'),
      },
    });
  }

  // Team reports list & download/delete
  const repListMatch = path.match(/^\/api\/v1\/teams\/([^/]+)\/reports(?:\/([^/]+))?$/);
  if (repListMatch) {
    const [, teamId, reportId] = repListMatch;
    const sess = await requireSession(req, env);

    if (req.method === 'GET' && !reportId) {
      await requireTeamRole(env.DB, sess.user.id, teamId, 'viewer');
      const res = await env.DB.prepare(
        'SELECT * FROM reports WHERE team_id = ? ORDER BY created_at DESC LIMIT 100'
      )
        .bind(teamId)
        .all();
      return jsonResponse({ reports: res.results || [] });
    }

    if (req.method === 'GET' && reportId) {
      await requireTeamRole(env.DB, sess.user.id, teamId, 'viewer');
      const rep = await env.DB.prepare('SELECT * FROM reports WHERE id = ? AND team_id = ?')
        .bind(reportId, teamId)
        .first<any>();
      if (!rep) throw new HttpError(404, 'report_not_found', 'Report not found');

      const fmt = url.searchParams.get('format') || 'json';
      const key =
        fmt === 'html' ? rep.r2_key_html : fmt === 'junit' ? rep.r2_key_junit : rep.r2_key_json;
      if (!key) throw new HttpError(404, 'format_unavailable', `Format ${fmt} not available for this report`);

      const ct =
        fmt === 'html'
          ? 'text/html; charset=utf-8'
          : fmt === 'junit'
          ? 'application/xml; charset=utf-8'
          : 'application/json; charset=utf-8';

      const art = await env.DB.prepare(
        'SELECT body_text, content_type FROM report_artifacts WHERE r2_key = ? AND team_id = ?'
      )
        .bind(key, teamId)
        .first<{ body_text: string; content_type: string }>();
      if (!art) throw new HttpError(404, 'artifact_missing', 'Report artifact not found');
      return new Response(art.body_text, {
        status: 200,
        headers: {
          'Content-Type': art.content_type || ct,
          'X-Content-Type-Options': 'nosniff',
        },
      });
    }

    if (req.method === 'DELETE' && reportId) {
      await requireTeamRole(env.DB, sess.user.id, teamId, 'admin');
      await reserveD1Writes(env, teamId, 3);
      const rep = await env.DB.prepare('SELECT * FROM reports WHERE id = ? AND team_id = ?')
        .bind(reportId, teamId)
        .first<any>();
      if (!rep) {
        await reconcileD1Usage(env.DB, teamId, { d1WritesDelta: -3 });
        throw new HttpError(404, 'report_not_found', 'Report not found');
      }

      const cleaned = await deleteJobArtifactsAndMeasure(env.DB, teamId, rep.job_id);
      await env.DB.prepare('DELETE FROM reports WHERE id = ? AND team_id = ?').bind(reportId, teamId).run();
      await recordAudit(env.DB, teamId, sess.user.id, null, 'report.deleted', 'report', reportId, {});
      if (cleaned.deleted || !cleaned.deleted) {
        await reconcileD1Usage(env.DB, teamId, {
          d1WritesDelta: cleaned.deleted ? 0 : -1,
          d1ArtifactBytes: cleaned.deleted ? -cleaned.removedBytes : 0,
        });
      }
      return jsonResponse({ status: 'deleted', id: reportId });
    }
  }

  // Team jobs routes
  const jobMatch = path.match(/^\/api\/v1\/teams\/([^/]+)\/jobs(?:\/([^/]+))?(?:\/(.+))?$/);
  if (!jobMatch) return null;
  const [, teamId, jobId, sub] = jobMatch;
  const sess = await requireSession(req, env);

  if (req.method === 'GET' && !jobId) {
    await requireTeamRole(env.DB, sess.user.id, teamId, 'viewer');
    const res = await env.DB.prepare(
      'SELECT * FROM jobs WHERE team_id = ? ORDER BY created_at DESC LIMIT 100'
    )
      .bind(teamId)
      .all();
    return jsonResponse({ jobs: res.results || [] });
  }

  if (req.method === 'POST' && !jobId) {
    await requireTeamRole(env.DB, sess.user.id, teamId, 'operator');

    const body = (await req.json()) as {
      environment_id?: string;
      scenario_id?: string;
      idempotency_key?: string;
      options?: Record<string, unknown>;
    };
    const envId = (body.environment_id || '').trim();
    const scenarioId = (body.scenario_id || '').trim();
    const idemKey = (body.idempotency_key || crypto.randomUUID()).trim();

    const scenario = SCENARIO_CATALOG.find((s) => s.id === scenarioId);
    if (!scenario) {
      throw new HttpError(400, 'invalid_scenario', 'Unknown or disallowed scenario_id');
    }

    const release = await reserveD1Writes(env, teamId, 2);
    try {
      const envRow = await env.DB.prepare(
        'SELECT id, env_class, is_destructive_enabled, require_two_person_approval, capabilities_json FROM environments WHERE id = ? AND team_id = ?'
      )
        .bind(envId, teamId)
        .first<{
          id: string;
          env_class: string;
          is_destructive_enabled: number;
          require_two_person_approval: number;
          capabilities_json: string;
        }>();
      if (!envRow) throw new HttpError(404, 'environment_not_found', 'Environment not found');

      let caps: Partial<AgentCapabilities> = {};
      try {
        caps = JSON.parse(envRow.capabilities_json || '{}');
      } catch {
        caps = {};
      }

      const support = evaluateScenarioSupport(
        scenario,
        envRow.env_class,
        Boolean(envRow.is_destructive_enabled),
        caps
      );
      if (!support.supported) {
        throw new HttpError(422, 'scenario_not_supported', support.reason);
      }

      // Check idempotency key
      const existing = await env.DB.prepare('SELECT * FROM jobs WHERE team_id = ? AND idempotency_key = ?')
        .bind(teamId, idemKey)
        .first();
      if (existing) {
        await release();
        return jsonResponse(existing, 200);
      }

      const needsApproval = scenario.requiresApproval && Boolean(envRow.require_two_person_approval);
      const initialStatus = needsApproval ? 'pending_approval' : 'queued';
      const id = crypto.randomUUID();
      const now = new Date().toISOString();

      await env.DB.prepare(
        `INSERT INTO jobs (id, team_id, environment_id, scenario_id, status, idempotency_key, options_json, requested_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
        .bind(id, teamId, envId, scenarioId, initialStatus, idemKey, JSON.stringify(body.options || {}), sess.user.id, now)
        .run();

      await recordAudit(env.DB, teamId, sess.user.id, null, 'job.created', 'job', id, {
        scenario_id: scenarioId,
        environment_id: envId,
        status: initialStatus,
      });

      return jsonResponse(
        { id, team_id: teamId, environment_id: envId, scenario_id: scenarioId, status: initialStatus, created_at: now },
        201
      );
    } catch (err) {
      await release();
      throw err;
    }
  }

  if (jobId && req.method === 'GET' && !sub) {
    await requireTeamRole(env.DB, sess.user.id, teamId, 'viewer');
    const job = await env.DB.prepare('SELECT * FROM jobs WHERE id = ? AND team_id = ?').bind(jobId, teamId).first();
    if (!job) throw new HttpError(404, 'job_not_found', 'Job not found');
    const events = await env.DB.prepare('SELECT * FROM job_events WHERE job_id = ? AND team_id = ? ORDER BY seq ASC')
      .bind(jobId, teamId)
      .all();
    const report = await env.DB.prepare('SELECT * FROM reports WHERE job_id = ? AND team_id = ?')
      .bind(jobId, teamId)
      .first();
    return jsonResponse({ job, events: events.results || [], report: report || null });
  }

  if (jobId && req.method === 'POST' && sub === 'approve') {
    await requireTeamRole(env.DB, sess.user.id, teamId, 'admin');
    await reserveD1Writes(env, teamId, 2);
    const job = await env.DB.prepare('SELECT id, status, requested_by FROM jobs WHERE id = ? AND team_id = ?')
      .bind(jobId, teamId)
      .first<{ id: string; status: string; requested_by: string }>();
    if (!job) {
      await reconcileD1Usage(env.DB, teamId, { d1WritesDelta: -2 });
      throw new HttpError(404, 'job_not_found', 'Job not found');
    }
    if (job.status !== 'pending_approval') {
      await reconcileD1Usage(env.DB, teamId, { d1WritesDelta: -2 });
      throw new HttpError(409, 'job_not_pending_approval', 'Job is not awaiting approval');
    }
    if (job.requested_by === sess.user.id) {
      await reconcileD1Usage(env.DB, teamId, { d1WritesDelta: -2 });
      throw new HttpError(403, 'two_person_approval_required', 'A different admin/owner must approve this destructive test');
    }

    const now = new Date().toISOString();
    const upd = await env.DB.prepare(
      `UPDATE jobs SET status = 'queued', approved_by = ?, approved_at = ?
       WHERE id = ? AND team_id = ? AND status = 'pending_approval' AND requested_by != ?`
    )
      .bind(sess.user.id, now, jobId, teamId, sess.user.id)
      .run();
    if (!upd.meta.changes) {
      await reconcileD1Usage(env.DB, teamId, { d1WritesDelta: -2 });
      throw new HttpError(409, 'job_not_pending_approval', 'Job was already approved, cancelled, or modified');
    }
    await recordAudit(env.DB, teamId, sess.user.id, null, 'job.approved', 'job', jobId, {});
    return jsonResponse({ id: jobId, status: 'queued', approved_by: sess.user.id, approved_at: now });
  }

  if (jobId && req.method === 'POST' && sub === 'cancel') {
    await requireTeamRole(env.DB, sess.user.id, teamId, 'operator');
    await reserveD1Writes(env, teamId, 3);
    const now = new Date().toISOString();
    const res = await env.DB.prepare(
      `UPDATE jobs
       SET status = 'cancelled', completed_at = ?, lease_token_hash = NULL, lease_expires_at = NULL
       WHERE id = ? AND team_id = ? AND status IN ('pending_approval', 'queued', 'leased', 'running')`
    )
      .bind(now, jobId, teamId)
      .run();
    if (!res.meta.changes) {
      await reconcileD1Usage(env.DB, teamId, { d1WritesDelta: -3 });
      throw new HttpError(409, 'job_cannot_cancel', 'Job not found or already terminal');
    }
    // Clean up any partial uploaded artifacts for this cancelled job and reconcile d1_artifact_bytes_stored.
    const cleaned = await deleteJobArtifactsAndMeasure(env.DB, teamId, jobId);
    await recordAudit(env.DB, teamId, sess.user.id, null, 'job.cancelled', 'job', jobId, {});
    await reconcileD1Usage(env.DB, teamId, {
      d1WritesDelta: cleaned.deleted ? 0 : -1,
      d1ArtifactBytes: cleaned.deleted ? -cleaned.removedBytes : 0,
    });
    return jsonResponse({ id: jobId, status: 'cancelled' });
  }

  return null;
}
