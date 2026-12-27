import { Env, jsonResponse } from '../types';

export async function handleHealth(req: Request, env: Env, path: string): Promise<Response | null> {
  if (req.method === 'GET' && path === '/health/live') {
    return jsonResponse({ status: 'alive', environment: env.ENVIRONMENT || 'staging' });
  }
  if (req.method === 'GET' && path === '/api/v1/health') {
    let d1Ok = false;
    try {
      await env.DB.prepare('SELECT 1 AS ok').first();
      d1Ok = true;
    } catch {
      d1Ok = false;
    }
    return jsonResponse(
      {
        status: d1Ok ? 'ready' : 'degraded',
        environment: env.ENVIRONMENT || 'staging',
        bindings: { d1: d1Ok, artifact_store: 'd1_bounded' },
      },
      d1Ok ? 200 : 503
    );
  }
  return null;
}
