import type { APIRoute } from 'astro';

import { bindings } from '#astro/bindings';
import { authorizeOwner, ownerConfigured } from '#astro/owner-session';
import { changeTags, listTags } from '#server/budget/tag-management';

export const ALL: APIRoute = async context => {
  const { DB, SINGLE_USER_TOKEN } = bindings;
  if (!DB || !SINGLE_USER_TOKEN || !ownerConfigured(bindings)) {
    return new Response(null, { status: 503 });
  }
  const status = await authorizeOwner(context, SINGLE_USER_TOKEN);
  if (status !== 200) return new Response(null, { status });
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
};
