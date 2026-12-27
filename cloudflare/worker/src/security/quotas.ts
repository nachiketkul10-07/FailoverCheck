import { Env, HttpError } from '../types';

// Conservative Cloudflare Free-tier caps (below documented 10GB R2 / 100k D1 writes/day)
const DEFAULT_R2_MAX_BYTES = 1024 * 1024 * 1024; // 1 GB staging cap (10% of 10 GB free tier)
const DEFAULT_D1_DAILY_WRITES_CAP = 80_000; // 80% of 100k/day free tier

export function getFreeTierCaps(env: Env) {
  return {
    r2MaxBytes: Number(env.FREE_TIER_R2_MAX_BYTES) || DEFAULT_R2_MAX_BYTES,
    d1DailyWritesCap: Number(env.FREE_TIER_D1_DAILY_WRITES_CAP) || DEFAULT_D1_DAILY_WRITES_CAP,
  };
}

export async function recordUsage(
  db: D1Database,
  teamId: string,
  delta: { workerRequests?: number; d1Writes?: number; r2Bytes?: number; r2Ops?: number }
): Promise<void> {
  const day = new Date().toISOString().slice(0, 10);
  await db
    .prepare(
      `INSERT INTO usage_counters (team_id, period_day, worker_requests, d1_writes, r2_bytes_stored, r2_ops)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (team_id, period_day) DO UPDATE SET
         worker_requests = worker_requests + excluded.worker_requests,
         d1_writes = d1_writes + excluded.d1_writes,
         r2_bytes_stored = MAX(0, r2_bytes_stored + excluded.r2_bytes_stored),
         r2_ops = r2_ops + excluded.r2_ops`
    )
    .bind(
      teamId,
      day,
      delta.workerRequests ?? 0,
      delta.d1Writes ?? 0,
      delta.r2Bytes ?? 0,
      delta.r2Ops ?? 0
    )
    .run();
}

export async function enforceR2StorageCap(env: Env, incomingBytes: number): Promise<void> {
  const { r2MaxBytes } = getFreeTierCaps(env);
  const row = await env.DB.prepare('SELECT COALESCE(SUM(size_bytes), 0) AS total_bytes FROM reports').first<{
    total_bytes: number;
  }>();
  const currentBytes = Number(row?.total_bytes ?? 0);
  if (currentBytes + incomingBytes > r2MaxBytes) {
    throw new HttpError(
      507,
      'free_tier_storage_cap_reached',
      `R2 free-tier safety cap (${r2MaxBytes} bytes) would be exceeded; delete older reports first`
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
