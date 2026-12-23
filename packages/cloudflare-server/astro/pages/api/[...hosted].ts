import type { APIRoute } from 'astro';

import { bindings } from '#astro/bindings';
import { authorizeOwner, ownerConfigured } from '#astro/owner-session';
import { serveHostedApi } from '#server/index';

// The standalone Worker and Astro use the same hosted API contract. Strip
// only the Astro mount point; the original request keeps its body and query.
export const ALL: APIRoute = async context => {
  const { url } = context;
  let { request } = context;
  let browserRegister = false;
  const path = url.pathname.slice('/api'.length);
  // Limit browser session access to the batch endpoints used by the SPA and
  // the read-only snapshot used by Settings > Export. Other imports and
  // destructive hosted routes keep their token-only contract.
  const browserBatch =
    request.method === 'POST' &&
    (path === '/budget/transactions/batch' ||
      path === '/budget/entities/batch');
  const browserSnapshot =
    request.method === 'GET' && path === '/budget/snapshot';
  if (
    (browserBatch || browserSnapshot) &&
    !request.headers.has('Authorization') &&
    !request.headers.has('X-ACTUAL-TOKEN')
  ) {
    const token = bindings.SINGLE_USER_TOKEN;
    if (!token || !ownerConfigured(bindings)) {
      return new Response(null, { status: 503 });
    }
    const status = await authorizeOwner(context, token);
    if (status !== 200) return new Response(null, { status });
    const headers = new Headers(request.headers);
    headers.set('Authorization', `Bearer ${token}`);
    request = new Request(request, { headers });
    browserRegister = path === '/budget/transactions/batch';
  }
  const response = await serveHostedApi(
    request,
    bindings,
    path,
    browserRegister,
  );
  response.headers.set('Cache-Control', 'private, no-store');
  return response;
};
