import type { APIRoute } from 'astro';

import { ownerRoute } from '#astro/owner-route';
import { changeTags, listTags } from '#server/budget/tag-management';

export const ALL: APIRoute = ownerRoute(async (context, DB) => {
  const headers = { 'Cache-Control': 'private, no-store' };
  if (context.request.method === 'GET') {
    return Response.json({ result: await listTags(DB) }, { headers });
  }
  if (context.request.method !== 'POST') {
    return new Response(null, { status: 405, headers: { Allow: 'GET, POST' } });
  }
  const input: unknown = await context.request.json().catch(() => null);
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return new Response(null, { status: 400 });
  }
  const changed = await changeTags(DB, input as Record<string, unknown>);
  return Response.json(
    { result: changed.result },
    { status: changed.status, headers },
  );
});
