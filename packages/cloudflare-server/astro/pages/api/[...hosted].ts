import type { APIRoute } from 'astro';

import { bindings } from '#astro/bindings';
import { serveHostedApi } from '#server/index';

// The standalone Worker and Astro use the same hosted API contract. Strip
// only the Astro mount point; the original request keeps its body and query.
export const ALL: APIRoute = async ({ request, url }) => {
  const response = await serveHostedApi(
    request,
    bindings,
    url.pathname.slice('/api'.length),
  );
  response.headers.set('Cache-Control', 'private, no-store');
  return response;
};
