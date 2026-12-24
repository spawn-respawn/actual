import type { APIRoute } from 'astro';

import { json, ownerRoute } from '#astro/owner-route';
import {
  parseActivityPage,
  validActivityCategory,
} from '#server/budget/budget-activity';
import { parseBudgetMonth } from '#server/budget/budget-month';
import { readBudgetActivity } from '#server/budget/transaction-reads';

export const GET: APIRoute = ownerRoute(async ({ url }, DB) => {
  const month = parseBudgetMonth(url.searchParams.get('month'));
  const category = url.searchParams.get('category');
  const page = parseActivityPage(url.searchParams.get('page'));
  if (month === null || !validActivityCategory(category) || page === null) {
    return json({ error: 'expected a valid month, category and page' }, 400);
  }
  const activity = await readBudgetActivity(DB, month, category, page);
  return activity ? json(activity) : json({ error: 'category not found' }, 404);
});
