import type { APIRoute } from 'astro';

import { bindings } from '#astro/bindings';
import { authorizeOwner, ownerConfigured } from '#astro/owner-session';
import {
  changeBudgetCategory,
  isCategoryTransferRequired,
  parseCategoryChange,
  readBudgetCategories,
  sortBudgetCategories,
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
};
