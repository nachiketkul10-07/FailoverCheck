import { AgentCapabilities, Env, HttpError, JobStatus, jsonResponse } from '../types';
import { randomToken, sanitizeText, sha256Hex } from '../security/crypto';
import { enforceR2StorageCap, recordUsage } from '../security/quotas';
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

export async function handleAgentProtocolRoutes(req: Request, env: Env, url: URL): Promise<Response | null> {
  const path = url.pathname;
  if (!path.startsWith('/api/agent/')) return null;

  // 1. One-time enrollment exchange (enrollment_code -> long-lived agent token)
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

  // 2. Heartbeat + capability report
  if (req.method === 'POST' && path === '/api/agent/heartbeat') {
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
    const job = await env.DB.prepare(
      `SELECT id, team_id, environment_id, scenario_id, options_json, status
       FROM jobs
       WHERE team_id = ? AND environment_id = ?
         AND (status = 'queued' OR (status = 'leased' AND lease_expires_at <= ?))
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
      return jsonResponse({ job: null });
    }

    const leaseToken = randomToken(16);
    const leaseHash = await sha256Hex(leaseToken);
    const leaseExpires = new Date(Date.now() + 90_000).toISOString();

    const upd = await env.DB.prepare(
      `UPDATE jobs
       SET status = 'leased', agent_id = ?, lease_token_hash = ?, lease_expires_at = ?, started_at = COALESCE(started_at, ?)
       WHERE id = ? AND (status = 'queued' OR (status = 'leased' AND lease_expires_at <= ?))`
    )
      .bind(agent.id, leaseHash, leaseExpires, now, job.id, now)
      .run();

    if (!upd.meta.changes) {
      return jsonResponse({ job: null });
    }

    return jsonResponse({
      job: {
        id: job.id,
        team_id: job.team_id,
        environment_id: job.environment_id,
        scenario_id: job.scenario_id,
        options: JSON.parse(job.options_json || '{}'),
        lease_token: leaseToken,
        lease_expires_at: leaseExpires,
      },
    });
  }

  // 5. Append job progress events & renew lease
  const eventsMatch = path.match(/^\/api\/agent\/jobs\/([^/]+)\/events$/);
  if (eventsMatch && req.method === 'POST') {
    const jobId = eventsMatch[1];
    const body = (await req.json()) as {
      lease_token?: string;
      events?: Array<{ seq: number; phase: string; event_type: string; component: string; node_id?: string; message: string }>;
    };
    const leaseHash = await sha256Hex(body.lease_token || '');
    const job = await env.DB.prepare(
      'SELECT id FROM jobs WHERE id = ? AND team_id = ? AND agent_id = ? AND lease_token_hash = ? AND lease_expires_at > ?'
    )
      .bind(jobId, agent.team_id, agent.id, leaseHash, now)
      .first();
    if (!job) {
      throw new HttpError(403, 'invalid_job_lease', 'Invalid job or expired lease');
    }

    const leaseExpires = new Date(Date.now() + 90_000).toISOString();
    const stmts: D1PreparedStatement[] = [
      env.DB.prepare("UPDATE jobs SET status = 'running', lease_expires_at = ? WHERE id = ?").bind(leaseExpires, jobId),
    ];
    for (const ev of (body.events || []).slice(0, 50)) {
      stmts.push(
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
    }
    await env.DB.batch(stmts);
    return jsonResponse({ status: 'ok', lease_expires_at: leaseExpires });
  }

  // 6. Upload report artifact (json | html | junit) to R2 with tenant-scoped key
  const reportMatch = path.match(/^\/api\/agent\/jobs\/([^/]+)\/report\/(json|html|junit)$/);
  if (reportMatch && req.method === 'PUT') {
    const [, jobId, format] = reportMatch;
    const leaseHeader = req.headers.get('X-Job-Lease') || '';
    const leaseHash = await sha256Hex(leaseHeader);
    const job = await env.DB.prepare(
      'SELECT id, environment_id, scenario_id FROM jobs WHERE id = ? AND team_id = ? AND agent_id = ? AND lease_token_hash = ? AND lease_expires_at > ?'
    )
      .bind(jobId, agent.team_id, agent.id, leaseHash, now)
      .first<{ id: string; environment_id: string; scenario_id: string }>();
    if (!job) {
      throw new HttpError(403, 'invalid_job_lease', 'Invalid job or expired lease for report upload');
    }

    const rawBody = await req.text();
    const byteSize = new TextEncoder().encode(rawBody).byteLength;
    const maxArtifactBytes = env.REPORTS_BUCKET ? 4 * 1024 * 1024 : 512 * 1024;
    if (byteSize > maxArtifactBytes) {
      throw new HttpError(413, 'report_too_large', `Report artifact exceeds ${maxArtifactBytes} byte limit`);
    }
    await enforceR2StorageCap(env, byteSize);

    const r2Key = `teams/${agent.team_id}/jobs/${jobId}/report.${format === 'junit' ? 'xml' : format}`;
    const contentType =
      format === 'json'
        ? 'application/json; charset=utf-8'
        : format === 'html'
        ? 'text/html; charset=utf-8'
        : 'application/xml; charset=utf-8';

    if (env.REPORTS_BUCKET) {
      await env.REPORTS_BUCKET.put(r2Key, rawBody, {
        httpMetadata: { contentType },
        customMetadata: { team_id: agent.team_id, job_id: jobId },
      });
    } else {
      await env.DB.prepare(
        `INSERT INTO report_artifacts (r2_key, team_id, job_id, format, content_type, body_text, size_bytes, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (r2_key) DO UPDATE SET body_text = excluded.body_text, size_bytes = excluded.size_bytes`
      )
        .bind(r2Key, agent.team_id, jobId, format, contentType, rawBody, byteSize, now)
        .run();
    }

    await recordUsage(env.DB, agent.team_id, { workerRequests: 1, r2Bytes: byteSize, r2Ops: 1 });
    return jsonResponse({ r2_key: r2Key, size_bytes: byteSize });
  }

  // 7. Complete job and register report metadata in D1
  const completeMatch = path.match(/^\/api\/agent\/jobs\/([^/]+)\/complete$/);
  if (completeMatch && req.method === 'POST') {
    const jobId = completeMatch[1];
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
    const leaseHash = await sha256Hex(body.lease_token || '');
    const job = await env.DB.prepare(
      'SELECT id, environment_id, scenario_id FROM jobs WHERE id = ? AND team_id = ? AND agent_id = ? AND lease_token_hash = ? AND lease_expires_at > ?'
    )
      .bind(jobId, agent.team_id, agent.id, leaseHash, now)
      .first<{ id: string; environment_id: string; scenario_id: string }>();
    if (!job) {
      throw new HttpError(403, 'invalid_job_lease', 'Invalid job or expired lease');
    }

    const stmts: D1PreparedStatement[] = [
      env.DB.prepare(
        `UPDATE jobs
         SET status = ?, completed_at = ?, lease_token_hash = NULL, summary_json = ?, error_message = ?
         WHERE id = ? AND team_id = ?`
      ).bind(
        body.status,
        now,
        JSON.stringify(body.summary || {}),
        sanitizeText(body.error_message || ''),
        jobId,
        agent.team_id
      ),
    ];

    if (body.report?.r2_key_json) {
      // Enforce tenant-scoped prefix on R2 keys
      const expectedPrefix = `teams/${agent.team_id}/jobs/${jobId}/`;
      if (!body.report.r2_key_json.startsWith(expectedPrefix)) {
        throw new HttpError(403, 'invalid_r2_key', 'Report key must match tenant job prefix');
      }
      stmts.push(
        env.DB.prepare(
          `INSERT INTO reports (id, job_id, team_id, environment_id, scenario_id, outcome, r2_key_json, r2_key_html, r2_key_junit, checksum_sha256, size_bytes, rto_ms, rto_status, availability_pct, invariants_passed, invariants_total, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (job_id) DO NOTHING`
        ).bind(
          crypto.randomUUID(),
          jobId,
          agent.team_id,
          job.environment_id,
          job.scenario_id,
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
      );
    }

    await env.DB.batch(stmts);
    await recordAudit(env.DB, agent.team_id, null, agent.id, 'job.completed', 'job', jobId, {
      status: body.status,
      scenario_id: job.scenario_id,
    });
    return jsonResponse({ status: 'recorded', job_id: jobId });
  }

  return null;
}
