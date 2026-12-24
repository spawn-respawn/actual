import type { APIRoute } from 'astro';

import { ownerRoute } from '#astro/owner-route';
import { createBudgetRecordStore } from '#server/budget/budget-record-store';

export const GET: APIRoute = ownerRoute(async (_context, DB) => {
  const store = createBudgetRecordStore(DB);
  try {
    const entries = await store.list('transaction_filters');
    const data = entries.map(({ id, value: row }) => {
      let conditions: unknown = row.conditions ?? [];
      if (typeof conditions === 'string') conditions = JSON.parse(conditions);
      return {
        ...row,
        id,
        conditions,
        conditionsOp: row.conditions_op ?? 'and',
      };
    });
    return Response.json(
      { data },
      { headers: { 'Cache-Control': 'private, no-store' } },
    );
  } catch {
    return new Response(null, { status: 500 });
  }
});

export const POST: APIRoute = ownerRoute(async (context, DB) => {
  const store = createBudgetRecordStore(DB);
  const input: unknown = await context.request.json().catch(() => null);
  if (
    !input ||
    typeof input !== 'object' ||
    !('action' in input) ||
    !('filter' in input)
  ) {
    return new Response(null, { status: 400 });
  }
  const action = input.action;
  const value = input.filter;
  if (action === 'delete') {
    const id =
      typeof value === 'string'
        ? value
        : value &&
            typeof value === 'object' &&
            'id' in value &&
            typeof value.id === 'string'
          ? value.id
          : null;
    if (!id) return new Response(null, { status: 400 });
    const removed = await store.tombstone('transaction_filters', id);
    return new Response(null, { status: removed ? 204 : 404 });
  }
  if (
    (action !== 'create' && action !== 'update') ||
    !value ||
    typeof value !== 'object'
  ) {
    return new Response(null, { status: 400 });
  }
  const wrapped = value as Record<string, unknown>;
  const state =
    wrapped.state && typeof wrapped.state === 'object'
      ? (wrapped.state as Record<string, unknown>)
      : wrapped;
  if (
    typeof state.name !== 'string' ||
    !state.name.trim() ||
    state.name.length > 120 ||
    !Array.isArray(state.conditions) ||
    state.conditions.length === 0 ||
    (state.conditionsOp !== 'and' && state.conditionsOp !== 'or')
  ) {
    return new Response(null, { status: 400 });
  }
  const id =
    action === 'create'
      ? crypto.randomUUID()
      : typeof state.id === 'string'
        ? state.id
        : null;
  if (!id) return new Response(null, { status: 400 });
  const exists = Boolean(await store.read('transaction_filters', id));
  if (action === 'update' && !exists) {
    return new Response(null, { status: 404 });
  }
  const row = {
    id,
    name: state.name.trim(),
    conditions: state.conditions,
    conditions_op: state.conditionsOp,
    tombstone: false,
  };
  await store.write('transaction_filters', id, row);
  return Response.json({ id }, { status: action === 'create' ? 201 : 200 });
});
