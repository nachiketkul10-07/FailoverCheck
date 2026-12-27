interface PagesEnv {
  WORKER_API_URL?: string;
}

export const onRequest: PagesFunction<PagesEnv> = async (context) => {
  const workerBase = (context.env.WORKER_API_URL || 'https://failovercheck-api-staging.nachikulkarni333.workers.dev').replace(/\/+$/, '');
  const incomingUrl = new URL(context.request.url);
  const targetUrl = `${workerBase}${incomingUrl.pathname}${incomingUrl.search}`;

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
  const outHeaders = new Headers(upstream.headers);
  return new Response(upstream.body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers: outHeaders,
  });
};
