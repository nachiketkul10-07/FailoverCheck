import { describe, expect, it, vi } from 'vitest';
import { onRequest } from '../functions/api/[[path]]';

describe('Pages Functions same-origin API proxy', () => {
  it('returns 503 when WORKER_API_URL is not configured', async () => {
    const res = await onRequest({
      request: new Request('https://failovercheck.pages.dev/api/v1/health'),
      env: {},
    });
    expect(res.status).toBe(503);
  });

  it('forwards /api/v1/* and /api/agent/* preserving cookies and redirects', async () => {
    const fetchSpy = vi.fn().mockResolvedValue(
      new Response(null, {
        status: 302,
        headers: {
          Location: 'https://github.com/login/oauth/authorize',
          'Set-Cookie': 'fc_session=abc; HttpOnly; SameSite=Lax; Secure',
        },
      })
    );
    vi.stubGlobal('fetch', fetchSpy);

    const res = await onRequest({
      request: new Request('https://failovercheck-team-staging.pages.dev/api/v1/auth/github/login', {
        headers: { Cookie: 'fc_session=xyz' },
      }),
      env: { WORKER_API_URL: 'https://failovercheck-api-staging.nachikulkarni333.workers.dev' },
    });

    expect(res.status).toBe(302);
    expect(res.headers.get('Set-Cookie')).toContain('HttpOnly');
    expect(fetchSpy).toHaveBeenCalledWith(
      'https://failovercheck-api-staging.nachikulkarni333.workers.dev/api/v1/auth/github/login',
      expect.objectContaining({ redirect: 'manual' })
    );

    await onRequest({
      request: new Request('https://failovercheck-team-staging.pages.dev/api/agent/poll', {
        method: 'POST',
        headers: { Authorization: 'Bearer fca_tok' },
        body: '{}',
      }),
      env: { WORKER_API_URL: 'https://failovercheck-api-staging.nachikulkarni333.workers.dev' },
    });
    expect(fetchSpy).toHaveBeenLastCalledWith(
      'https://failovercheck-api-staging.nachikulkarni333.workers.dev/api/agent/poll',
      expect.objectContaining({ method: 'POST' })
    );
  });
});
