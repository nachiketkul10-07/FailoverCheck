import { Env, HttpError, jsonResponse } from './types';
import { buildCorsHeaders, MemoryRateLimiter } from './security/ratelimit';
import { sanitizeText } from './security/crypto';
import { handleHealth } from './routes/health';
import { handleAuthRoutes } from './routes/auth';
import { handleTeamRoutes } from './routes/teams';
import { handleEnvironmentRoutes } from './routes/environments';
import { handleAgentAdminRoutes } from './routes/agents';
import { handleAgentProtocolRoutes } from './routes/agent_api';
import { handleJobAndReportRoutes } from './routes/jobs';

const limiter = new MemoryRateLimiter(120, 60_000);

export async function handleRequest(req: Request, env: Env): Promise<Response> {
  const url = new URL(req.url);
  const origin = req.headers.get('Origin');
  const cors = buildCorsHeaders(origin, env.ALLOWED_ORIGINS || '');

  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: cors });
  }

  const clientIP = req.headers.get('CF-Connecting-IP') || 'unknown';
  const rl = limiter.allow(`${clientIP}:${url.pathname.startsWith('/api/agent/') ? 'agent' : 'api'}`);
  if (!rl.allowed) {
    return jsonResponse(
      { code: 'rate_limited', message: 'Too many requests; retry later' },
      429,
      { ...cors, 'Retry-After': String(Math.ceil((rl.resetAt - Date.now()) / 1000)) }
    );
  }

  const contentLength = Number(req.headers.get('Content-Length') || 0);
  const maxBody = url.pathname.includes('/report/') ? 4 * 1024 * 1024 : 1024 * 1024;
  if (contentLength > maxBody) {
    return jsonResponse({ code: 'payload_too_large', message: 'Request body too large' }, 413, cors);
  }

  try {
    const handlers = [
      () => handleHealth(req, env, url.pathname),
      () => handleAuthRoutes(req, env, url),
      () => handleAgentProtocolRoutes(req, env, url),
      () => handleAgentAdminRoutes(req, env, url),
      () => handleEnvironmentRoutes(req, env, url),
      () => handleJobAndReportRoutes(req, env, url),
      () => handleTeamRoutes(req, env, url),
    ];

    for (const h of handlers) {
      const res = await h();
      if (res) {
        const merged = new Headers(res.headers);
        for (const [k, v] of Object.entries(cors)) {
          merged.set(k, v);
        }
        return new Response(res.body, { status: res.status, headers: merged });
      }
    }

    return jsonResponse({ code: 'not_found', message: 'Endpoint not found' }, 404, cors);
  } catch (err) {
    if (err instanceof HttpError) {
      return jsonResponse({ code: err.code, message: err.message }, err.status, cors);
    }
    const msg = err instanceof Error ? sanitizeText(err.message) : 'Internal error';
    return jsonResponse({ code: 'internal_error', message: msg }, 500, cors);
  }
}

export default {
  fetch(req: Request, env: Env): Promise<Response> {
    return handleRequest(req, env);
  },
};
