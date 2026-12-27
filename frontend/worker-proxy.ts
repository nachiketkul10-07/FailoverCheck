interface Env {
  ASSETS: Fetcher;
  API_WORKER?: Fetcher;
  WORKER_API_URL?: string;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/') || url.pathname === '/health/live') {
      const workerBase = (
        env.WORKER_API_URL || 'https://failovercheck-api-staging.nachikulkarni333.workers.dev'
      ).replace(/\/+$/, '');
      const targetUrl = `${workerBase}${url.pathname}${url.search}`;
      const headers = new Headers(request.headers);
      headers.set('X-Forwarded-Host', url.host);
      headers.set('X-Forwarded-Proto', url.protocol.replace(':', ''));
      headers.delete('Host');

      const init: RequestInit = {
        method: request.method,
        headers,
        redirect: 'manual',
      };
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        init.body = request.body;
      }
      if (env.API_WORKER) {
        return env.API_WORKER.fetch(new Request(targetUrl, init));
      }
      return fetch(targetUrl, init);
    }
    return env.ASSETS.fetch(request);
  },
};
