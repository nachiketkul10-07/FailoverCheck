import { Env, HttpError, SessionContext, UserRow } from '../types';
import { randomToken, sha256Hex, timingSafeEqualHex } from '../security/crypto';

export const SESSION_COOKIE_NAME = 'fc_session';

export function parseCookies(cookieHeader: string | null): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = decodeURIComponent(part.slice(idx + 1).trim());
    out[k] = v;
  }
  return out;
}

export async function createSession(
  db: D1Database,
  userId: string,
  ttlHours = 24 * 7
): Promise<{ rawToken: string; csrfToken: string; expiresAt: string }> {
  const rawToken = randomToken(32);
  const tokenHash = await sha256Hex(rawToken);
  const csrfToken = randomToken(24);
  const sessionId = crypto.randomUUID();
  const now = new Date();
  const expiresAt = new Date(now.getTime() + ttlHours * 3600 * 1000).toISOString();

  await db
    .prepare(
      'INSERT INTO sessions (id, user_id, token_hash, csrf_token, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?)'
    )
    .bind(sessionId, userId, tokenHash, csrfToken, expiresAt, now.toISOString())
    .run();

  return { rawToken, csrfToken, expiresAt };
}

export async function requireSession(req: Request, env: Env): Promise<SessionContext> {
  const cookies = parseCookies(req.headers.get('Cookie'));
  const rawToken = cookies[SESSION_COOKIE_NAME];
  if (!rawToken) {
    throw new HttpError(401, 'unauthorized', 'Authentication required');
  }
  const tokenHash = await sha256Hex(rawToken);
  const row = await env.DB.prepare(
    `SELECT s.id AS session_id, s.csrf_token, s.expires_at,
            u.id, u.github_id, u.github_login, u.display_name, u.avatar_url, u.email, u.created_at
     FROM sessions s
     JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = ?`
  )
    .bind(tokenHash)
    .first<UserRow & { session_id: string; csrf_token: string; expires_at: string }>();

  if (!row) {
    throw new HttpError(401, 'unauthorized', 'Invalid or expired session');
  }
  if (Date.parse(row.expires_at) <= Date.now()) {
    await env.DB.prepare('DELETE FROM sessions WHERE id = ?').bind(row.session_id).run();
    throw new HttpError(401, 'session_expired', 'Session expired; please sign in again');
  }

  // Enforce CSRF token on state-changing browser requests
  if (req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'OPTIONS') {
    const providedCsrf = req.headers.get('X-CSRF-Token') || '';
    if (!providedCsrf || !timingSafeEqualHex(providedCsrf, row.csrf_token)) {
      throw new HttpError(403, 'csrf_invalid', 'Invalid or missing CSRF token');
    }
  }

  return {
    sessionId: row.session_id,
    csrfToken: row.csrf_token,
    user: {
      id: row.id,
      github_id: row.github_id,
      github_login: row.github_login,
      display_name: row.display_name,
      avatar_url: row.avatar_url,
      email: row.email,
      created_at: row.created_at,
    },
  };
}

export function buildSessionCookie(rawToken: string, expiresAt: string, isHttps: boolean): string {
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(rawToken)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Expires=${new Date(expiresAt).toUTCString()}`,
  ];
  if (isHttps) parts.push('Secure');
  return parts.join('; ');
}

export function clearSessionCookie(isHttps: boolean): string {
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=0',
  ];
  if (isHttps) parts.push('Secure');
  return parts.join('; ');
}
