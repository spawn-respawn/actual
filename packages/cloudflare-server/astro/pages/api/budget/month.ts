import type { APIRoute } from 'astro';

import { json, ownerRoute } from '#astro/owner-route';
import { parseBudgetMonth, readBudgetMonth } from '#server/budget/budget-month';

export const GET: APIRoute = ownerRoute(async ({ url }, DB) => {
  const month = parseBudgetMonth(url.searchParams.get('month'));
  if (month === null) return json({ error: 'month must be YYYY-MM' }, 400);
  return json(await readBudgetMonth(DB, month));
});
