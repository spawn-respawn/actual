import type { APIRoute } from 'astro';

import { json, ownerRoute } from '#astro/owner-route';
import {
  changeBudgetCategory,
  isCategoryTransferRequired,
  parseCategoryChange,
  readBudgetCategories,
  sortBudgetCategories,
} from '#server/budget/budget-categories';

export const ALL: APIRoute = ownerRoute(async (context, DB) => {
  const { request } = context;
  if (request.method !== 'GET' && request.method !== 'POST') {
    return new Response(null, { status: 405, headers: { Allow: 'GET, POST' } });
  }
  if (request.method === 'GET') {
    return json({ groups: await readBudgetCategories(DB) });
  }
  const input: unknown = await request.json().catch(() => null);
  if (
    input &&
    typeof input === 'object' &&
    'action' in input &&
    input.action === 'must-transfer'
  ) {
    if (!('id' in input) || typeof input.id !== 'string' || !input.id) {
      return json({ error: 'invalid category id' }, 400);
    }
    return json({ data: await isCategoryTransferRequired(DB, input.id) });
  }
  if (
    input &&
    typeof input === 'object' &&
    'action' in input &&
    input.action === 'sort'
  ) {
    if (
      !('groupId' in input) ||
      typeof input.groupId !== 'string' ||
      !input.groupId ||
      !('direction' in input) ||
      (input.direction !== 'asc' && input.direction !== 'desc')
    ) {
      return json({ error: 'invalid category sort' }, 400);
    }
    await sortBudgetCategories(DB, input.groupId, input.direction);
    return new Response(null, { status: 204 });
  }
  const change = parseCategoryChange(input);
  if (!change) return json({ error: 'invalid category or group change' }, 400);
  const id = await changeBudgetCategory(DB, change);
  if (!id) {
    return json(
      { error: 'change unavailable for this category or group' },
      409,
    );
  }
  return json({ id }, change.operation === 'create' ? 201 : 200);
});
