import { AgentCapabilities, Env, HttpError, JobStatus, jsonResponse } from '../types';
import { randomToken, sanitizeText, sha256Hex } from '../security/crypto';
import {
  deleteJobArtifactsAndMeasure,
  enforceD1ArtifactStorageCap,
  getFreeTierCaps,
  getTotalD1ArtifactBytes,
  reconcileD1Usage,
  recordUsage,
  reserveD1Writes,
} from '../security/quotas';
import { recordAudit } from './teams';

interface AgentAuthRow {
  id: string;
  team_id: string;
  environment_id: string;
  name: string;
  status: string;
  revoked_at: string | null;
}

async function requireAgentAuth(req: Request, env: Env): Promise<AgentAuthRow> {
  const auth = req.headers.get('Authorization') || '';
  if (!auth.startsWith('Bearer ')) {
    throw new HttpError(401, 'agent_unauthorized', 'Missing Bearer agent credential');
  }
  const rawToken = auth.slice(7).trim();
  if (!rawToken) {
    throw new HttpError(401, 'agent_unauthorized', 'Empty Bearer agent credential');
  }
  const tokenHash = await sha256Hex(rawToken);
  const row = await env.DB.prepare(
    'SELECT id, team_id, environment_id, name, status, revoked_at FROM agents WHERE token_hash = ?'
  )
    .bind(tokenHash)
    .first<AgentAuthRow>();

  if (!row || row.revoked_at || row.status === 'revoked') {
    throw new HttpError(401, 'agent_unauthorized', 'Invalid or revoked agent credential');
  }
  return row;
}

async function claimNextJob(env: Env, agent: AgentAuthRow, now: string) {
  const job = await env.DB.prepare(
    `SELECT id, team_id, environment_id, scenario_id, options_json, status
     FROM jobs
     WHERE team_id = ? AND environment_id = ?
       AND (status = 'queued' OR (status IN ('leased', 'running') AND lease_expires_at <= ?))
     ORDER BY created_at ASC
     LIMIT 1`
  )
    .bind(agent.team_id, agent.environment_id, now)
    .first<{
      id: string;
      team_id: string;
      environment_id: string;
      scenario_id: string;
      options_json: string;
      status: JobStatus;
    }>();

  if (!job) {
    return null;
  }

  const leaseToken = randomToken(16);
  const leaseHash = await sha256Hex(leaseToken);
  const leaseExpires = new Date(Date.now() + 90_000).toISOString();

  const upd = await env.DB.prepare(
    `UPDATE jobs
     SET status = 'leased', agent_id = ?, lease_token_hash = ?, lease_expires_at = ?, started_at = COALESCE(started_at, ?)
     WHERE id = ? AND team_id = ?
       AND (status = 'queued' OR (status IN ('leased', 'running') AND lease_expires_at <= ?))`
  )
    .bind(agent.id, leaseHash, leaseExpires, now, job.id, agent.team_id, now)
    .run();

  if (!upd.meta.changes) {
    return null;
  }

  return {
    id: job.id,
    team_id: job.team_id,
    environment_id: job.environment_id,
    scenario_id: job.scenario_id,
    options: JSON.parse(job.options_json || '{}'),
    lease_token: leaseToken,
    lease_expires_at: leaseExpires,
  };
}

export async function handleAgentProtocolRoutes(req: Request, env: Env, url: URL): Promise<Response | null> {
  const path = url.pathname;
  if (!path.startsWith('/api/agent/')) return null;

  // 1. Atomic one-time enrollment exchange (enrollment_code -> long-lived agent token)
  if (req.method === 'POST' && path === '/api/agent/enroll') {
    const body = (await req.json()) as {
      enrollment_code?: string;
      hostname?: string;
      os_arch?: string;
      version?: string;
    };
    const code = (body.enrollment_code || '').trim();
    if (!code) {
      throw new HttpError(400, 'invalid_enrollment_code', 'enrollment_code is required');
    }
    const codeHash = await sha256Hex(code);
    const agent = await env.DB.prepare(
      'SELECT id, team_id, environment_id, name, enrollment_expires_at, revoked_at FROM agents WHERE enrollment_code_hash = ?'
    )
      .bind(codeHash)
      .first<{
        id: string;
        team_id: string;
        environment_id: string;
        name: string;
        enrollment_expires_at: string | null;
        revoked_at: string | null;
      }>();

    if (!agent || agent.revoked_at) {
      throw new HttpError(401, 'enrollment_invalid', 'Enrollment code is invalid or revoked');
    }
    if (agent.enrollment_expires_at && Date.parse(agent.enrollment_expires_at) <= Date.now()) {
      throw new HttpError(410, 'enrollment_expired', 'Enrollment code has expired');
    }

    await reserveD1Writes(env, agent.team_id, 2);

    const rawAgentToken = `fca_${randomToken(32)}`;
    const tokenHash = await sha256Hex(rawAgentToken);
    const now = new Date().toISOString();

    const upd = await env.DB.prepare(
      `UPDATE agents
       SET token_hash = ?, enrollment_code_hash = NULL, enrollment_expires_at = NULL,
           status = 'online', hostname = ?, os_arch = ?, version = ?, last_seen_at = ?
       WHERE id = ? AND enrollment_code_hash = ? AND token_hash IS NULL`
    )
      .bind(
        tokenHash,
        sanitizeText(body.hostname || ''),
        sanitizeText(body.os_arch || ''),
        sanitizeText(body.version || ''),
        now,
        agent.id,
        codeHash
      )
      .run();

    if (!upd.meta.changes) {
      await reconcileD1Usage(env.DB, agent.team_id, { d1WritesDelta: -2 });
      throw new HttpError(409, 'enrollment_already_used', 'Enrollment code was already exchanged');
    }

    await recordAudit(env.DB, agent.team_id, null, agent.id, 'agent.enrolled', 'agent', agent.id, {
      hostname: sanitizeText(body.hostname || ''),
      version: sanitizeText(body.version || ''),
    });

    return jsonResponse({
      agent_id: agent.id,
      team_id: agent.team_id,
      environment_id: agent.environment_id,
      agent_token: rawAgentToken,
    });
  }

  const agent = await requireAgentAuth(req, env);
  const now = new Date().toISOString();

  // Combined poll endpoint (heartbeat + job claim in 1 request to halve Free-tier usage)
  if (req.method === 'POST' && path === '/api/agent/poll') {
    await reserveD1Writes(env, agent.team_id, 3);
    const body = (await req.json().catch(() => ({}))) as {
      version?: string;
      hostname?: string;
      os_arch?: string;
      capabilities?: Partial<AgentCapabilities>;
    };
    const capsJson = JSON.stringify(body.capabilities || {});
    await env.DB.batch([
      env.DB.prepare(
        `UPDATE agents SET status = 'online', version = ?, hostname = ?, os_arch = ?, capabilities_json = ?, last_seen_at = ? WHERE id = ?`
      ).bind(
        sanitizeText(body.version || ''),
        sanitizeText(body.hostname || ''),
        sanitizeText(body.os_arch || ''),
        capsJson,
        now,
        agent.id
      ),
      env.DB.prepare(
        'UPDATE environments SET capabilities_json = ?, last_discovered_at = ? WHERE id = ? AND team_id = ?'
      ).bind(capsJson, now, agent.environment_id, agent.team_id),
    ]);
    const job = await claimNextJob(env, agent, now);
    if (!job) {
      await reconcileD1Usage(env.DB, agent.team_id, { d1WritesDelta: -1 });
    }
    return jsonResponse({ status: 'ok', server_time: now, job });
  }

  // 2. Heartbeat + capability report (kept for compatibility)
  if (req.method === 'POST' && path === '/api/agent/heartbeat') {
    await reserveD1Writes(env, agent.team_id, 2);
    const body = (await req.json()) as {
      version?: string;
      hostname?: string;
      os_arch?: string;
      capabilities?: Partial<AgentCapabilities>;
    };
    const capsJson = JSON.stringify(body.capabilities || {});
    await env.DB.batch([
      env.DB.prepare(
        `UPDATE agents SET status = 'online', version = ?, hostname = ?, os_arch = ?, capabilities_json = ?, last_seen_at = ? WHERE id = ?`
      ).bind(
        sanitizeText(body.version || ''),
        sanitizeText(body.hostname || ''),
        sanitizeText(body.os_arch || ''),
        capsJson,
        now,
        agent.id
      ),
      env.DB.prepare('UPDATE environments SET capabilities_json = ?, last_discovered_at = ? WHERE id = ? AND team_id = ?').bind(
        capsJson,
        now,
        agent.environment_id,
        agent.team_id
      ),
    ]);
    return jsonResponse({ status: 'ok', server_time: now });
  }

  // 3. Discovery topology snapshot (no DSNs or credentials allowed)
  if (req.method === 'POST' && path === '/api/agent/discovery') {
    await reserveD1Writes(env, agent.team_id, 1);
    const body = (await req.json()) as {
      topology?: Record<string, unknown>;
      capabilities?: Partial<AgentCapabilities>;
      pg_topology_type?: string;
    };
    const topoJson = sanitizeText(JSON.stringify(body.topology || {})).slice(0, 16384);
    const rawTopo = JSON.stringify(body.topology || {});
    const safeTopo = rawTopo.includes('postgres://') || rawTopo.includes('postgresql://') ? topoJson : rawTopo;
    const capsJson = JSON.stringify(body.capabilities || {});

    await env.DB.prepare(
      `UPDATE environments
       SET pg_topology_type = ?, capabilities_json = ?, discovered_topology_json = ?, last_discovered_at = ?
       WHERE id = ? AND team_id = ?`
    )
      .bind(
        sanitizeText(body.pg_topology_type || 'unknown'),
        capsJson,
        safeTopo,
        now,
        agent.environment_id,
        agent.team_id
      )
      .run();
    return jsonResponse({ status: 'updated', last_discovered_at: now });
  }

  // 4. Claim next queued job (or reclaim expired lease) for this agent's environment
  if (req.method === 'POST' && path === '/api/agent/jobs/claim') {
    await reserveD1Writes(env, agent.team_id, 1);
    const claimed = await claimNextJob(env, agent, now);
    if (!claimed) {
      await reconcileD1Usage(env.DB, agent.team_id, { d1WritesDelta: -1 });
    }
    return jsonResponse({ job: claimed });
  }

  // 5. Append job progress events & renew lease atomically via conditional UPDATE
  const eventsMatch = path.match(/^\/api\/agent\/jobs\/([^/]+)\/events$/);
  if (eventsMatch && req.method === 'POST') {
    const jobId = eventsMatch[1];
    const body = (await req.json()) as {
      lease_token?: string;
      events?: Array<{ seq: number; phase: string; event_type: string; component: string; node_id?: string; message: string }>;
    };
    const evs = (body.events || []).slice(0, 50);
    await reserveD1Writes(env, agent.team_id, 1 + evs.length);

    const leaseHash = await sha256Hex(body.lease_token || '');
    const leaseExpires = new Date(Date.now() + 90_000).toISOString();

    const upd = await env.DB.prepare(
      `UPDATE jobs
       SET status = 'running', lease_expires_at = ?
       WHERE id = ? AND team_id = ? AND agent_id = ?
         AND lease_token_hash = ? AND lease_expires_at > ?
         AND status IN ('leased', 'running')`
    )
      .bind(leaseExpires, jobId, agent.team_id, agent.id, leaseHash, now)
      .run();

    if (!upd.meta.changes) {
      await reconcileD1Usage(env.DB, agent.team_id, { d1WritesDelta: -(1 + evs.length) });
      throw new HttpError(409, 'invalid_job_lease', 'Job cancelled, reclaimed, or lease expired');
    }

    if (evs.length > 0) {
      const stmts = evs.map((ev) =>
        env.DB.prepare(
          `INSERT OR IGNORE INTO job_events (job_id, team_id, seq, phase, event_type, component, node_id, message, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).bind(
          jobId,
          agent.team_id,
          ev.seq,
          sanitizeText(ev.phase),
          sanitizeText(ev.event_type),
          sanitizeText(ev.component),
          sanitizeText(ev.node_id || ''),
          sanitizeText(ev.message),
          now
        )
      );
      await env.DB.batch(stmts);
    }
    return jsonResponse({ status: 'ok', lease_expires_at: leaseExpires });
  }

  // 6. Upload report artifact (json | html | junit) to bounded D1 store
  const reportMatch = path.match(/^\/api\/agent\/jobs\/([^/]+)\/report\/(json|html|junit)$/);
  if (reportMatch && req.method === 'PUT') {
    const [, jobId, format] = reportMatch;
    await reserveD1Writes(env, agent.team_id, 1);
    const leaseHeader = req.headers.get('X-Job-Lease') || '';
    const leaseHash = await sha256Hex(leaseHeader);
    const job = await env.DB.prepare(
      `SELECT id, environment_id, scenario_id
       FROM jobs
       WHERE id = ? AND team_id = ? AND agent_id = ?
         AND lease_token_hash = ? AND lease_expires_at > ?
         AND status IN ('leased', 'running')`
    )
      .bind(jobId, agent.team_id, agent.id, leaseHash, now)
      .first<{ id: string; environment_id: string; scenario_id: string }>();
    if (!job) {
      await reconcileD1Usage(env.DB, agent.team_id, { d1WritesDelta: -1 });
      throw new HttpError(409, 'invalid_job_lease', 'Invalid job, cancelled, or expired lease for report upload');
    }

    const rawBody = await req.text();
    const byteSize = new TextEncoder().encode(rawBody).byteLength;
    const maxArtifactBytes = 512 * 1024;
    if (byteSize > maxArtifactBytes) {
      await reconcileD1Usage(env.DB, agent.team_id, { d1WritesDelta: -1 });
      throw new HttpError(413, 'report_too_large', `Report artifact exceeds ${maxArtifactBytes} byte D1 limit`);
    }
    const r2Key = `teams/${agent.team_id}/jobs/${jobId}/report.${format === 'junit' ? 'xml' : format}`;
    const existingArt = await env.DB.prepare(
      'SELECT body_text, content_type, size_bytes, upload_token FROM report_artifacts WHERE r2_key = ? AND team_id = ?'
    )
      .bind(r2Key, agent.team_id)
      .first<{ body_text: string; content_type: string; size_bytes: number; upload_token: string }>();
    const prevBytes = Number(existingArt?.size_bytes ?? 0);
    try {
      await enforceD1ArtifactStorageCap(env, Math.max(0, byteSize - prevBytes));
    } catch (err) {
      await reconcileD1Usage(env.DB, agent.team_id, { d1WritesDelta: -1 });
      throw err;
    }

    const contentType =
      format === 'json'
        ? 'application/json; charset=utf-8'
        : format === 'html'
        ? 'text/html; charset=utf-8'
        : 'application/xml; charset=utf-8';
    const uploadToken = crypto.randomUUID();

    await env.DB.prepare(
      `INSERT INTO report_artifacts (r2_key, team_id, job_id, format, content_type, body_text, size_bytes, upload_token, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (r2_key) DO UPDATE SET body_text = excluded.body_text, content_type = excluded.content_type, size_bytes = excluded.size_bytes, upload_token = excluded.upload_token`
    )
      .bind(r2Key, agent.team_id, jobId, format, contentType, rawBody, byteSize, uploadToken, now)
      .run();

    const rollbackUpload = async () => {
      if (existingArt) {
        await env.DB.prepare(
          `UPDATE report_artifacts
           SET body_text = ?, content_type = ?, size_bytes = ?, upload_token = ?
           WHERE r2_key = ? AND team_id = ? AND upload_token = ?`
        )
          .bind(
            existingArt.body_text,
            existingArt.content_type,
            existingArt.size_bytes,
            existingArt.upload_token ?? '',
            r2Key,
            agent.team_id,
            uploadToken
          )
          .run();
      } else {
        await env.DB.prepare(
          'DELETE FROM report_artifacts WHERE r2_key = ? AND team_id = ? AND upload_token = ?'
        )
          .bind(r2Key, agent.team_id, uploadToken)
          .run();
      }
      await reconcileD1Usage(env.DB, agent.team_id, { d1WritesDelta: 0 });
    };

    // Post-insert concurrent cap check & lease check: restore previous artifact or remove only our failed insert by upload_token
    const { d1ArtifactsMaxBytes } = getFreeTierCaps(env);
    const totalAfter = await getTotalD1ArtifactBytes(env.DB);
    if (totalAfter > d1ArtifactsMaxBytes) {
      await rollbackUpload();
      throw new HttpError(507, 'free_tier_storage_cap_reached', 'D1 artifact storage cap exceeded by concurrent upload');
    }

    const stillActive = await env.DB.prepare(
      `SELECT id FROM jobs
       WHERE id = ? AND team_id = ? AND agent_id = ?
         AND lease_token_hash = ? AND lease_expires_at > ?
         AND status IN ('leased', 'running')`
    )
      .bind(jobId, agent.team_id, agent.id, leaseHash, new Date().toISOString())
      .first();
    if (!stillActive) {
      await rollbackUpload();
      throw new HttpError(409, 'invalid_job_lease', 'Job lease expired or was cancelled during upload');
    }

    await reconcileD1Usage(env.DB, agent.team_id, {
      d1ArtifactBytes: byteSize - prevBytes,
    });
    return jsonResponse({ r2_key: r2Key, size_bytes: byteSize });
  }

  // 7. Complete job atomically with conditional UPDATE and register report metadata
  const completeMatch = path.match(/^\/api\/agent\/jobs\/([^/]+)\/complete$/);
  if (completeMatch && req.method === 'POST') {
    const jobId = completeMatch[1];
    await reserveD1Writes(env, agent.team_id, 3);
    const body = (await req.json()) as {
      lease_token?: string;
      status: 'passed' | 'failed' | 'blocked' | 'not_supported' | 'cancelled' | 'timed_out';
      error_message?: string;
      summary?: Record<string, unknown>;
      report?: {
        r2_key_json: string;
        r2_key_html?: string;
        r2_key_junit?: string;
        checksum_sha256: string;
        size_bytes: number;
        rto_ms?: number | null;
        rto_status?: string;
        availability_pct?: number | null;
        invariants_passed?: number;
        invariants_total?: number;
      };
    };
    const allowedStatuses = ['passed', 'failed', 'blocked', 'not_supported', 'cancelled', 'timed_out'];
    if (!allowedStatuses.includes(body.status)) {
      throw new HttpError(400, 'invalid_job_status', 'Invalid terminal job status');
    }

    // Validate report prefix and confirm artifact exists BEFORE transitioning job state
    const expectedPrefix = `teams/${agent.team_id}/jobs/${jobId}/`;
    if (body.report?.r2_key_json) {
      if (!body.report.r2_key_json.startsWith(expectedPrefix)) {
        throw new HttpError(403, 'invalid_r2_key', 'Report key must match tenant job prefix');
      }
      const artExists = await env.DB.prepare(
        'SELECT r2_key FROM report_artifacts WHERE r2_key = ? AND team_id = ? AND job_id = ?'
      )
        .bind(body.report.r2_key_json, agent.team_id, jobId)
        .first();
      if (!artExists) {
        throw new HttpError(400, 'report_artifact_missing', 'Referenced JSON report artifact was not uploaded');
      }
    }

    const jobRow = await env.DB.prepare('SELECT environment_id, scenario_id FROM jobs WHERE id = ? AND team_id = ?')
      .bind(jobId, agent.team_id)
      .first<{ environment_id: string; scenario_id: string }>();

    const leaseHash = await sha256Hex(body.lease_token || '');
    const upd = await env.DB.prepare(
      `UPDATE jobs
       SET status = ?, completed_at = ?, lease_token_hash = NULL, lease_expires_at = NULL,
           summary_json = ?, error_message = ?
       WHERE id = ? AND team_id = ? AND agent_id = ?
         AND lease_token_hash = ? AND lease_expires_at > ?
         AND status IN ('leased', 'running')`
    )
      .bind(
        body.status,
        now,
        JSON.stringify(body.summary || {}),
        sanitizeText(body.error_message || ''),
        jobId,
        agent.team_id,
        agent.id,
        leaseHash,
        now
      )
      .run();

    if (!upd.meta.changes) {
      const existing = await env.DB.prepare(
        'SELECT status, agent_id FROM jobs WHERE id = ? AND team_id = ?'
      )
        .bind(jobId, agent.team_id)
        .first<{ status: string; agent_id: string | null }>();
      if (existing && existing.agent_id === agent.id && existing.status === body.status) {
        // Repair incomplete report registration if a prior completion attempt crashed mid-way
        if (body.report?.r2_key_json && jobRow) {
          await env.DB.prepare(
            `INSERT INTO reports (id, job_id, team_id, environment_id, scenario_id, outcome, r2_key_json, r2_key_html, r2_key_junit, checksum_sha256, size_bytes, rto_ms, rto_status, availability_pct, invariants_passed, invariants_total, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT (job_id) DO NOTHING`
          )
            .bind(
              crypto.randomUUID(), jobId, agent.team_id, jobRow.environment_id, jobRow.scenario_id,
              body.status, body.report.r2_key_json, body.report.r2_key_html || '', body.report.r2_key_junit || '',
              body.report.checksum_sha256, body.report.size_bytes || 0, body.report.rto_ms ?? null,
              body.report.rto_status || 'unavailable', body.report.availability_pct ?? null,
              body.report.invariants_passed ?? 0, body.report.invariants_total ?? 0, now
            )
            .run();
        }
        return jsonResponse({ status: 'recorded', job_id: jobId, idempotent: true });
      }
      const hasReport = await env.DB.prepare('SELECT id FROM reports WHERE job_id = ?').bind(jobId).first();
      if (!hasReport) {
        const cleaned = await deleteJobArtifactsAndMeasure(env.DB, agent.team_id, jobId);
        if (cleaned.deleted) {
          await recordUsage(env.DB, agent.team_id, {
            d1Writes: 1,
            d1ArtifactBytes: -cleaned.removedBytes,
          });
        }
      }
      throw new HttpError(409, 'job_lease_lost_or_cancelled', 'Cannot complete job: cancelled, expired, or reassigned');
    }

    if (body.report?.r2_key_json && jobRow) {
      await env.DB.prepare(
        `INSERT INTO reports (id, job_id, team_id, environment_id, scenario_id, outcome, r2_key_json, r2_key_html, r2_key_junit, checksum_sha256, size_bytes, rto_ms, rto_status, availability_pct, invariants_passed, invariants_total, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (job_id) DO NOTHING`
      )
        .bind(
          crypto.randomUUID(),
          jobId,
          agent.team_id,
          jobRow.environment_id,
          jobRow.scenario_id,
          body.status,
          body.report.r2_key_json,
          body.report.r2_key_html || '',
          body.report.r2_key_junit || '',
          body.report.checksum_sha256,
          body.report.size_bytes || 0,
          body.report.rto_ms ?? null,
          body.report.rto_status || 'unavailable',
          body.report.availability_pct ?? null,
          body.report.invariants_passed ?? 0,
          body.report.invariants_total ?? 0,
          now
        )
        .run();
    }

    await recordAudit(env.DB, agent.team_id, null, agent.id, 'job.completed', 'job', jobId, {
      status: body.status,
      scenario_id: jobRow?.scenario_id || '',
    });
    return jsonResponse({ status: 'recorded', job_id: jobId });
  }

  return null;
}
