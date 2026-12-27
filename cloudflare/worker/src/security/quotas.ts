import { Env, HttpError } from '../types';

// Conservative Cloudflare Free-tier caps:
// - 50 MB D1 artifact cap (1% of 5 GB D1 Free storage, no R2 card required)
// - 80,000 D1 writes/day cap (80% of 100,000/day D1 Free limit)
const DEFAULT_D1_ARTIFACTS_MAX_BYTES = 50 * 1024 * 1024;
const DEFAULT_D1_DAILY_WRITES_CAP = 80_000;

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
  await db
    .prepare(
      `INSERT INTO usage_counters (team_id, period_day, worker_requests, d1_writes, r2_bytes_stored, r2_ops)
       VALUES (?, ?, ?, ?, ?, 0)
       ON CONFLICT (team_id, period_day) DO UPDATE SET
         worker_requests = worker_requests + excluded.worker_requests,
         d1_writes = d1_writes + excluded.d1_writes,
         r2_bytes_stored = MAX(0, r2_bytes_stored + excluded.r2_bytes_stored)`
    )
    .bind(
      teamId,
      day,
      delta.workerRequests ?? 0,
      delta.d1Writes ?? 0,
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
      'Daily D1 write safety cap reached to protect Cloudflare Free tier limits'
    );
  }
}
