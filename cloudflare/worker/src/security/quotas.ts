import { Env, HttpError } from '../types';

// Application-level Free-tier safety thresholds (distinct from Cloudflare account limits:
// 500 MB per Free D1 DB, 5 GB aggregate account storage, 100,000 rows written/day account-wide).
// Note: These counters track estimated writes performed by this application and cannot
// guarantee account-wide quota compliance if other services share the same Cloudflare account.
const DEFAULT_D1_ARTIFACTS_MAX_BYTES = 50 * 1024 * 1024; // 50 MB cap
const DEFAULT_D1_DAILY_WRITES_CAP = 80_000; // 20,000-row safety margin below 100k/day

export function getFreeTierCaps(env: Env) {
  return {
    d1ArtifactsMaxBytes: Number(env.FREE_TIER_D1_ARTIFACTS_MAX_BYTES) || DEFAULT_D1_ARTIFACTS_MAX_BYTES,
    d1DailyWritesCap: Number(env.FREE_TIER_D1_DAILY_WRITES_CAP) || DEFAULT_D1_DAILY_WRITES_CAP,
  };
}

export async function recordUsage(
  db: D1Database,
  teamId: string,
  delta: { workerRequests?: number; d1Writes?: number; d1ArtifactBytes?: number }
): Promise<void> {
  const day = new Date().toISOString().slice(0, 10);
  // +1 accounts for the usage_counters upsert write itself
  const totalEstimatedWrites = (delta.d1Writes ?? 0) + 1;
  await db
    .prepare(
      `INSERT INTO usage_counters (team_id, period_day, worker_requests, d1_writes, d1_artifact_bytes_stored)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (team_id, period_day) DO UPDATE SET
         worker_requests = worker_requests + excluded.worker_requests,
         d1_writes = d1_writes + excluded.d1_writes,
         d1_artifact_bytes_stored = MAX(0, d1_artifact_bytes_stored + excluded.d1_artifact_bytes_stored)`
    )
    .bind(
      teamId,
      day,
      delta.workerRequests ?? 0,
      totalEstimatedWrites,
      delta.d1ArtifactBytes ?? 0
    )
    .run();
}

export async function getTotalD1ArtifactBytes(db: D1Database): Promise<number> {
  const row = await db
    .prepare('SELECT COALESCE(SUM(size_bytes), 0) AS total_bytes FROM report_artifacts')
    .first<{ total_bytes: number }>();
  return Number(row?.total_bytes ?? 0);
}

export async function enforceD1ArtifactStorageCap(env: Env, incomingBytes: number): Promise<void> {
  const { d1ArtifactsMaxBytes } = getFreeTierCaps(env);
  const currentBytes = await getTotalD1ArtifactBytes(env.DB);
  if (currentBytes + incomingBytes > d1ArtifactsMaxBytes) {
    throw new HttpError(
      507,
      'free_tier_storage_cap_reached',
      `D1 artifact free-tier safety cap (${d1ArtifactsMaxBytes} bytes) would be exceeded; delete older reports first`
    );
  }
}

export function estimateD1Writes(results: D1Result | D1Result[], fallback: number): number {
  const list = Array.isArray(results) ? results : [results];
  let observed = 0;
  for (const r of list) {
    const rw = (r?.meta as { rows_written?: number } | undefined)?.rows_written;
    if (typeof rw === 'number' && Number.isFinite(rw) && rw > 0) {
      observed += rw;
    }
  }
  return Math.max(fallback, observed);
}

export async function deleteJobArtifactsAndMeasure(
  db: D1Database,
  teamId: string,
  jobId: string
): Promise<{ removedBytes: number; deleted: boolean }> {
  const row = await db
    .prepare('SELECT COALESCE(SUM(size_bytes), 0) AS removed_bytes, COUNT(*) AS cnt FROM report_artifacts WHERE job_id = ? AND team_id = ?')
    .bind(jobId, teamId)
    .first<{ removed_bytes: number; cnt: number }>();
  const removedBytes = Number(row?.removed_bytes ?? 0);
  const cnt = Number(row?.cnt ?? 0);
  if (cnt === 0) {
    return { removedBytes: 0, deleted: false };
  }
  const del = await db
    .prepare('DELETE FROM report_artifacts WHERE job_id = ? AND team_id = ?')
    .bind(jobId, teamId)
    .run();
  if (!del.meta.changes) {
    return { removedBytes: 0, deleted: false };
  }
  return { removedBytes, deleted: true };
}

export async function reserveD1Writes(
  env: Env,
  teamId: string,
  estimatedWrites: number,
  workerRequests = 1
): Promise<() => Promise<void>> {
  const { d1DailyWritesCap } = getFreeTierCaps(env);
  const day = new Date().toISOString().slice(0, 10);
  // +1 accounts for the reservation INSERT/UPSERT write itself
  const totalReserved = Math.max(0, estimatedWrites) + 1;

  const upd = await env.DB.prepare(
    `INSERT INTO usage_counters (team_id, period_day, worker_requests, d1_writes, d1_artifact_bytes_stored)
     SELECT ?, ?, ?, ?, 0
     WHERE (
       (SELECT COALESCE(SUM(d1_writes), 0) FROM usage_counters WHERE period_day = ?) +
       (SELECT COALESCE(SUM(d1_writes), 0) FROM global_usage_counters WHERE period_day = ?) +
       ? <= ?
     )
     ON CONFLICT (team_id, period_day) DO UPDATE SET
       worker_requests = usage_counters.worker_requests + excluded.worker_requests,
       d1_writes = usage_counters.d1_writes + excluded.d1_writes
     WHERE (
       (SELECT COALESCE(SUM(d1_writes), 0) FROM usage_counters WHERE period_day = ?) +
       (SELECT COALESCE(SUM(d1_writes), 0) FROM global_usage_counters WHERE period_day = ?) +
       excluded.d1_writes <= ?
     )`
  )
    .bind(
      teamId,
      day,
      workerRequests,
      totalReserved,
      day,
      day,
      totalReserved,
      d1DailyWritesCap,
      day,
      day,
      d1DailyWritesCap
    )
    .run();

  if (!upd.meta.changes) {
    throw new HttpError(
      429,
      'free_tier_d1_write_cap_reached',
      `Application daily D1 write safety cap reached (${d1DailyWritesCap} estimated writes)`
    );
  }

  let released = false;
  return async () => {
    if (released || estimatedWrites <= 0) return;
    released = true;
    await reconcileD1Usage(env.DB, teamId, { d1WritesDelta: -estimatedWrites });
  };
}

export async function reserveGlobalD1Writes(
  env: Env,
  estimatedWrites: number,
  workerRequests = 1
): Promise<() => Promise<void>> {
  const { d1DailyWritesCap } = getFreeTierCaps(env);
  const day = new Date().toISOString().slice(0, 10);
  const totalReserved = Math.max(0, estimatedWrites) + 1;

  const upd = await env.DB.prepare(
    `INSERT INTO global_usage_counters (period_day, worker_requests, d1_writes)
     SELECT ?, ?, ?
     WHERE (
       (SELECT COALESCE(SUM(d1_writes), 0) FROM usage_counters WHERE period_day = ?) +
       (SELECT COALESCE(SUM(d1_writes), 0) FROM global_usage_counters WHERE period_day = ?) +
       ? <= ?
     )
     ON CONFLICT (period_day) DO UPDATE SET
       worker_requests = global_usage_counters.worker_requests + excluded.worker_requests,
       d1_writes = global_usage_counters.d1_writes + excluded.d1_writes
     WHERE (
       (SELECT COALESCE(SUM(d1_writes), 0) FROM usage_counters WHERE period_day = ?) +
       (SELECT COALESCE(SUM(d1_writes), 0) FROM global_usage_counters WHERE period_day = ?) +
       excluded.d1_writes <= ?
     )`
  )
    .bind(
      day,
      workerRequests,
      totalReserved,
      day,
      day,
      totalReserved,
      d1DailyWritesCap,
      day,
      day,
      d1DailyWritesCap
    )
    .run();

  if (!upd.meta.changes) {
    throw new HttpError(
      429,
      'free_tier_d1_write_cap_reached',
      `Application daily D1 write safety cap reached (${d1DailyWritesCap} estimated writes)`
    );
  }

  let released = false;
  return async () => {
    if (released || estimatedWrites <= 0) return;
    released = true;
    await reconcileGlobalD1Writes(env.DB, -estimatedWrites);
  };
}

export async function reconcileGlobalD1Writes(db: D1Database, d1WritesDelta: number): Promise<void> {
  if (d1WritesDelta === 0) return;
  const day = new Date().toISOString().slice(0, 10);
  const upd = await db
    .prepare(
      `UPDATE global_usage_counters
       SET d1_writes = MAX(0, d1_writes + ?)
       WHERE period_day = ?`
    )
    .bind(d1WritesDelta, day)
    .run();
  if (!upd.meta.changes && d1WritesDelta > 0) {
    await db
      .prepare(
        `INSERT OR IGNORE INTO global_usage_counters (period_day, worker_requests, d1_writes)
         VALUES (?, 0, MAX(0, ?))`
      )
      .bind(day, d1WritesDelta)
      .run();
  }
}

export async function reconcileD1Usage(
  db: D1Database,
  teamId: string,
  delta: { d1WritesDelta?: number; d1ArtifactBytes?: number }
): Promise<void> {
  const day = new Date().toISOString().slice(0, 10);
  const writesDelta = delta.d1WritesDelta ?? 0;
  const bytesDelta = delta.d1ArtifactBytes ?? 0;
  if (writesDelta === 0 && bytesDelta === 0) {
    return;
  }
  const upd = await db
    .prepare(
      `UPDATE usage_counters
       SET d1_writes = MAX(0, d1_writes + ?),
           d1_artifact_bytes_stored = MAX(0, d1_artifact_bytes_stored + ?)
       WHERE team_id = ? AND period_day = ?`
    )
    .bind(writesDelta, bytesDelta, teamId, day)
    .run();
  if (!upd.meta.changes && (writesDelta > 0 || bytesDelta > 0)) {
    await db
      .prepare(
        `INSERT OR IGNORE INTO usage_counters (team_id, period_day, worker_requests, d1_writes, d1_artifact_bytes_stored)
         VALUES (?, ?, 0, MAX(0, ?), MAX(0, ?))`
      )
      .bind(teamId, day, writesDelta, bytesDelta)
      .run();
  }
}

export async function enforceD1DailyWriteCap(env: Env): Promise<void> {
  const { d1DailyWritesCap } = getFreeTierCaps(env);
  const day = new Date().toISOString().slice(0, 10);
  const row = await env.DB.prepare('SELECT COALESCE(SUM(d1_writes), 0) AS writes FROM usage_counters WHERE period_day = ?')
    .bind(day)
    .first<{ writes: number }>();
  if (Number(row?.writes ?? 0) >= d1DailyWritesCap) {
    throw new HttpError(
      429,
      'free_tier_d1_write_cap_reached',
      'Application daily D1 write safety cap reached (80,000 estimated writes)'
    );
  }
}
