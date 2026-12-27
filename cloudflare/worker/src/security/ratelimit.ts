export interface RateBucket {
  count: number;
  resetAt: number;
}

// Note: MemoryRateLimiter operates per Worker isolate (best-effort edge burst
// protection). It is NOT globally consistent across Cloudflare PoPs on the Free
// tier without paid Durable Objects. Global abuse protection is enforced via
// D1 daily write caps and R2 storage caps in security/quotas.ts.
export class MemoryRateLimiter {
  private buckets = new Map<string, RateBucket>();
  private readonly maxPerWindow: number;
  private readonly windowMs: number;

  constructor(maxPerWindow = 120, windowMs = 60_000) {
    this.maxPerWindow = maxPerWindow;
    this.windowMs = windowMs;
  }

  allow(key: string, now = Date.now()): { allowed: boolean; remaining: number; resetAt: number } {
    const existing = this.buckets.get(key);
    if (!existing || now >= existing.resetAt) {
      const next: RateBucket = { count: 1, resetAt: now + this.windowMs };
      this.buckets.set(key, next);
      return { allowed: true, remaining: this.maxPerWindow - 1, resetAt: next.resetAt };
    }
    if (existing.count >= this.maxPerWindow) {
      return { allowed: false, remaining: 0, resetAt: existing.resetAt };
    }
    existing.count += 1;
    return { allowed: true, remaining: this.maxPerWindow - existing.count, resetAt: existing.resetAt };
  }
}

export function buildCorsHeaders(origin: string | null, allowedOriginsCsv: string): Record<string, string> {
  const allowed = allowedOriginsCsv
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const headers: Record<string, string> = {
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'Cache-Control': 'no-store',
  };
  if (origin && allowed.includes(origin)) {
    headers['Access-Control-Allow-Origin'] = origin;
    headers['Access-Control-Allow-Credentials'] = 'true';
    headers['Access-Control-Allow-Methods'] = 'GET,POST,PUT,PATCH,DELETE,OPTIONS';
    headers['Access-Control-Allow-Headers'] = 'Content-Type,X-CSRF-Token,Authorization';
    headers['Vary'] = 'Origin';
  }
  return headers;
}
