import type { APIRoute } from 'astro';

import { bindings } from '#astro/bindings';
import {
  ownerConfigured,
  ownerDigest,
  sessionCookie,
} from '#astro/owner-session';
import {
  changeBudgetCategory,
  parseCategoryChange,
  readBudgetCategories,
} from '#server/budget-categories';

function json(body: unknown, status = 200) {
  return Response.json(body, {
    status,
    headers: {
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

export const ALL: APIRoute = async ({ request, cookies }) => {
  if (request.method !== 'GET' && request.method !== 'POST') {
    return new Response(null, { status: 405, headers: { Allow: 'GET, POST' } });
  }
  const { DB, SINGLE_USER_TOKEN } = bindings;
  if (!ownerConfigured(bindings) || !DB || !SINGLE_USER_TOKEN) {
    return json({ error: 'server is not configured' }, 503);
  }
  const session = cookies.get(sessionCookie)?.value;
  if (
    request.headers.get('Authorization') !== `Bearer ${SINGLE_USER_TOKEN}` &&
    !(
      request.method === 'GET' &&
      session &&
      session === (await ownerDigest(SINGLE_USER_TOKEN))
    )
  ) {
    return json({ error: 'unauthorized' }, 401);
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
