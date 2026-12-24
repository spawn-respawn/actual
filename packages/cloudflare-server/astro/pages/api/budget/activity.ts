import type { APIRoute } from 'astro';

import { bindings } from '#astro/bindings';
import {
  ownerConfigured,
  ownerDigest,
  sessionCookie,
} from '#astro/owner-session';
import {
  parseActivityPage,
  readBudgetActivity,
  validActivityCategory,
} from '#server/budget/budget-activity';
import { parseBudgetMonth } from '#server/budget/budget-month';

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
  const category = url.searchParams.get('category');
  const page = parseActivityPage(url.searchParams.get('page'));
  if (month === null || !validActivityCategory(category) || page === null) {
    return json({ error: 'expected a valid month, category and page' }, 400);
  }
  const activity = await readBudgetActivity(DB, month, category, page);
  return activity ? json(activity) : json({ error: 'category not found' }, 404);
};
