interface PagesEnv {
  WORKER_API_URL?: string;
}

interface PagesContext {
  request: Request;
  env: PagesEnv;
}

export const onRequest = async (context: PagesContext): Promise<Response> => {
  const rawBase = (context.env.WORKER_API_URL || '').trim().replace(/\/+$/, '');
  if (!rawBase) {
    return new Response(
      JSON.stringify({
        code: 'proxy_not_configured',
        message: 'WORKER_API_URL environment variable is not configured on Pages',
      }),
      { status: 503, headers: { 'Content-Type': 'application/json; charset=utf-8' } }
    );
  }

  const incomingUrl = new URL(context.request.url);
  const targetUrl = `${rawBase}${incomingUrl.pathname}${incomingUrl.search}`;

  const headers = new Headers(context.request.headers);
  headers.set('X-Forwarded-Host', incomingUrl.host);
  headers.set('X-Forwarded-Proto', incomingUrl.protocol.replace(':', ''));
  headers.delete('Host');

  const init: RequestInit = {
    method: context.request.method,
    headers,
    redirect: 'manual',
  };
  if (context.request.method !== 'GET' && context.request.method !== 'HEAD') {
    init.body = context.request.body;
  }

  const upstream = await fetch(targetUrl, init);
  return new Response(upstream.body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers: new Headers(upstream.headers),
  });
};
