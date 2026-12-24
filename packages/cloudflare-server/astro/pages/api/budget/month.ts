import type { APIRoute } from 'astro';

import { bindings } from '#astro/bindings';
import {
  ownerConfigured,
  ownerDigest,
  sessionCookie,
} from '#astro/owner-session';
import { parseBudgetMonth, readBudgetMonth } from '#server/budget/budget-month';

function json(body: unknown, status = 200) {
  return Response.json(body, {
    status,
    headers: {
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

export const GET: APIRoute = async ({ url, cookies, request }) => {
  const { DB, SINGLE_USER_TOKEN } = bindings;
  if (!ownerConfigured(bindings) || !DB || !SINGLE_USER_TOKEN) {
    return json({ error: 'server is not configured' }, 503);
  }
  const session = cookies.get(sessionCookie)?.value;
  if (
    request.headers.get('Authorization') !== `Bearer ${SINGLE_USER_TOKEN}` &&
    (!session || session !== (await ownerDigest(SINGLE_USER_TOKEN)))
  ) {
    return json({ error: 'unauthorized' }, 401);
  }
  const month = parseBudgetMonth(url.searchParams.get('month'));
  if (month === null) return json({ error: 'month must be YYYY-MM' }, 400);
  return json(await readBudgetMonth(DB, month));
};
