import type { APIRoute } from 'astro';

import { ownerRoute } from '#astro/owner-route';
import { createBudgetRecordStore } from '#server/budget/budget-record-store';

export const ALL: APIRoute = ownerRoute(async (context, DB) => {
  const store = createBudgetRecordStore(DB);
  if (context.request.method === 'GET') {
    const entries = await store.list<{ value?: unknown }>('preferences', {
      includeTombstoned: true,
    });
    return Response.json(
      {
        budgetType: 'envelope',
        ...Object.fromEntries(
          entries
            .filter(
              ({ value }) => value.value !== null && value.value !== undefined,
            )
            .map(({ id, value }) => [id, value.value]),
        ),
      },
      { headers: { 'Cache-Control': 'private, no-store' } },
    );
  }
  if (context.request.method !== 'PUT') {
    return new Response(null, { status: 405, headers: { Allow: 'GET, PUT' } });
  }
  const input: unknown = await context.request.json().catch(() => null);
  if (
    !input ||
    typeof input !== 'object' ||
    !('id' in input) ||
    typeof input.id !== 'string' ||
    !/^[a-zA-Z][a-zA-Z0-9._-]{0,159}$/.test(input.id)
  ) {
    return new Response(null, { status: 400 });
  }
  const { id } = input;
  const value = 'value' in input ? input.value : null;
  if (
    (value !== null && (typeof value !== 'string' || value.length > 32768)) ||
    (id === 'budgetType' && value !== 'envelope' && value !== 'tracking')
  ) {
    return new Response(null, { status: 400 });
  }
  if (value === null) {
    await store.remove('preferences', id, { revision: 'if-changed' });
  } else {
    await store.write(
      'preferences',
      id,
      { id, value },
      { ifChanged: true, revision: 'if-changed' },
    );
  }
  return new Response(null, { status: 204 });
});
