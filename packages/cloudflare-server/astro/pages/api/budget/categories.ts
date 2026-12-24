import type { APIRoute } from 'astro';

import { bindings } from '#astro/bindings';
import { authorizeOwner, ownerConfigured } from '#astro/owner-session';
import {
  changeBudgetCategory,
  parseCategoryChange,
  readBudgetCategories,
} from '#server/budget/budget-categories';

function json(body: unknown, status = 200) {
  return Response.json(body, {
    status,
    headers: {
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

export const ALL: APIRoute = async context => {
  const { request } = context;
  if (request.method !== 'GET' && request.method !== 'POST') {
    return new Response(null, { status: 405, headers: { Allow: 'GET, POST' } });
  }
  const { DB, SINGLE_USER_TOKEN } = bindings;
  if (!ownerConfigured(bindings) || !DB || !SINGLE_USER_TOKEN) {
    return json({ error: 'server is not configured' }, 503);
  }
  const status = await authorizeOwner(context, SINGLE_USER_TOKEN);
  if (status !== 200) {
    return json(
      { error: status === 401 ? 'unauthorized' : 'invalid request origin' },
      status,
    );
  }
  if (request.method === 'GET') {
    return json({ groups: await readBudgetCategories(DB) });
  }
  const change = parseCategoryChange(await request.json().catch(() => null));
  if (!change) return json({ error: 'invalid category or group change' }, 400);
  const id = await changeBudgetCategory(DB, change);
  if (!id) {
    return json(
      { error: 'change unavailable for this category or group' },
      409,
    );
  }
  return json({ id }, change.operation === 'create' ? 201 : 200);
};
