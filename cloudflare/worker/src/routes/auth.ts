import { Env, HttpError, jsonResponse } from '../types';
import { randomToken } from '../security/crypto';
import {
  buildSessionCookie,
  clearSessionCookie,
  createSession,
  requireSession,
} from '../auth/session';
import { reserveGlobalD1Writes } from '../security/quotas';

export async function handleAuthRoutes(req: Request, env: Env, url: URL): Promise<Response | null> {
  const path = url.pathname;
  const isHttps = url.protocol === 'https:';

  if (req.method === 'GET' && path === '/api/v1/auth/github/login') {
    if (!env.GITHUB_CLIENT_ID) {
      throw new HttpError(503, 'oauth_not_configured', 'GitHub OAuth is not configured on this Worker');
    }
    const state = randomToken(24);
    const redirectTo = url.searchParams.get('redirect_to') || '/';
    const safeRedirect = redirectTo.startsWith('/') ? redirectTo : '/';
    const expiresAt = new Date(Date.now() + 10 * 60_000).toISOString();

    const release = await reserveGlobalD1Writes(env, 1);
    try {
      await env.DB.prepare('INSERT INTO oauth_states (state, redirect_to, expires_at) VALUES (?, ?, ?)')
        .bind(state, safeRedirect, expiresAt)
        .run();
    } catch (err) {
      await release();
      throw err;
    }

    const callbackUrl = env.GITHUB_CALLBACK_URL || `${url.origin}/api/v1/auth/github/callback`;
    const ghUrl = new URL('https://github.com/login/oauth/authorize');
    ghUrl.searchParams.set('client_id', env.GITHUB_CLIENT_ID);
    ghUrl.searchParams.set('redirect_uri', callbackUrl);
    ghUrl.searchParams.set('scope', 'read:user user:email');
    ghUrl.searchParams.set('state', state);

    return Response.redirect(ghUrl.toString(), 302);
  }

  if (req.method === 'GET' && path === '/api/v1/auth/github/callback') {
    const code = url.searchParams.get('code') || '';
    const state = url.searchParams.get('state') || '';
    if (!code || !state) {
      throw new HttpError(400, 'oauth_invalid_callback', 'Missing OAuth code or state');
    }

    const stateRow = await env.DB.prepare('SELECT state, redirect_to, expires_at FROM oauth_states WHERE state = ?')
      .bind(state)
      .first<{ state: string; redirect_to: string; expires_at: string }>();

    if (!stateRow || Date.parse(stateRow.expires_at) <= Date.now()) {
      throw new HttpError(400, 'oauth_state_invalid', 'OAuth state is invalid or expired');
    }
    const release = await reserveGlobalD1Writes(env, 3);
    try {
      await env.DB.prepare('DELETE FROM oauth_states WHERE state = ?').bind(state).run();

      if (!env.GITHUB_CLIENT_ID || !env.GITHUB_CLIENT_SECRET) {
        throw new HttpError(503, 'oauth_not_configured', 'GitHub OAuth secrets are not configured');
      }

      const tokenRes = await fetch('https://github.com/login/oauth/access_token', {
        method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify({
          client_id: env.GITHUB_CLIENT_ID,
          client_secret: env.GITHUB_CLIENT_SECRET,
          code,
          redirect_uri: env.GITHUB_CALLBACK_URL || `${url.origin}/api/v1/auth/github/callback`,
        }),
      });
      const tokenJson = (await tokenRes.json()) as { access_token?: string; error?: string };
      if (!tokenJson.access_token) {
        throw new HttpError(401, 'oauth_exchange_failed', 'GitHub token exchange failed');
      }

      const ghUserRes = await fetch('https://api.github.com/user', {
        headers: {
          Authorization: `Bearer ${tokenJson.access_token}`,
          Accept: 'application/vnd.github+json',
          'User-Agent': 'FailoverCheck-Cloud',
        },
      });
      if (!ghUserRes.ok) {
        throw new HttpError(401, 'oauth_profile_failed', 'Failed to load GitHub profile');
      }
      const ghUser = (await ghUserRes.json()) as {
        id: number;
        login: string;
        name?: string;
        avatar_url?: string;
        email?: string;
      };

      const now = new Date().toISOString();
      const githubId = String(ghUser.id);
      const userRow = await env.DB.prepare('SELECT id FROM users WHERE github_id = ?')
        .bind(githubId)
        .first<{ id: string }>();

      let userId = userRow?.id;
      if (!userId) {
        userId = crypto.randomUUID();
        await env.DB.prepare(
          'INSERT INTO users (id, github_id, github_login, display_name, avatar_url, email, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
        )
          .bind(
            userId,
            githubId,
            ghUser.login,
            ghUser.name || ghUser.login,
            ghUser.avatar_url || '',
            ghUser.email || '',
            now
          )
          .run();
      } else {
        await env.DB.prepare(
          'UPDATE users SET github_login = ?, display_name = ?, avatar_url = ? WHERE id = ?'
        )
          .bind(ghUser.login, ghUser.name || ghUser.login, ghUser.avatar_url || '', userId)
          .run();
      }

      const sess = await createSession(env.DB, userId);
      const frontendBase = (env.FRONTEND_URL || url.origin).replace(/\/+$/, '');
      const dest = `${frontendBase}${stateRow.redirect_to}`;
      return new Response(null, {
        status: 302,
        headers: {
          Location: dest,
          'Set-Cookie': buildSessionCookie(sess.rawToken, sess.expiresAt, isHttps),
        },
      });
    } catch (err) {
      await release();
      throw err;
    }
  }

  if (req.method === 'GET' && path === '/api/v1/auth/me') {
    const sess = await requireSession(req, env);
    const teamsRes = await env.DB.prepare(
      `SELECT t.id, t.name, t.slug, m.role, t.created_at
       FROM memberships m
       JOIN teams t ON t.id = m.team_id
       WHERE m.user_id = ?
       ORDER BY t.created_at ASC`
    )
      .bind(sess.user.id)
      .all();

    return jsonResponse({
      user: sess.user,
      csrf_token: sess.csrfToken,
      teams: teamsRes.results || [],
    });
  }

  if (req.method === 'POST' && path === '/api/v1/auth/logout') {
    const sess = await requireSession(req, env);
    const release = await reserveGlobalD1Writes(env, 1);
    try {
      await env.DB.prepare('DELETE FROM sessions WHERE id = ?').bind(sess.sessionId).run();
    } catch (err) {
      await release();
      throw err;
    }
    return jsonResponse(
      { status: 'logged_out' },
      200,
      { 'Set-Cookie': clearSessionCookie(isHttps) }
    );
  }

  return null;
}
