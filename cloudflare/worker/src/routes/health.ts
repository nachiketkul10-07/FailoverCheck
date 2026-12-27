import { Env, jsonResponse } from '../types';

export async function handleHealth(req: Request, env: Env, path: string): Promise<Response | null> {
  if (req.method === 'GET' && path === '/health/live') {
    return jsonResponse({ status: 'alive', environment: env.ENVIRONMENT || 'staging' });
  }
  if (req.method === 'GET' && path === '/api/v1/health') {
    let d1Ok = false;
    let r2Ok = false;
    try {
      await env.DB.prepare('SELECT 1 AS ok').first();
      d1Ok = true;
    } catch {
      d1Ok = false;
    }
    const r2Configured = Boolean(env.REPORTS_BUCKET);
    if (env.REPORTS_BUCKET) {
      try {
        await env.REPORTS_BUCKET.list({ limit: 1 });
        r2Ok = true;
      } catch {
        r2Ok = false;
      }
    }
    const ok = d1Ok && (!r2Configured || r2Ok);
    return jsonResponse(
      {
        status: ok ? 'ready' : 'degraded',
        environment: env.ENVIRONMENT || 'staging',
        bindings: { d1: d1Ok, r2: r2Ok, artifact_store: r2Configured ? 'r2' : 'd1_bounded' },
      },
      ok ? 200 : 503
    );
  }
  return null;
}
