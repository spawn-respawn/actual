import type { APIRoute } from 'astro';

import { json, ownerRoute } from '#astro/owner-route';
import { createBudgetRecordStore } from '#server/budget/budget-record-store';

function validId(value: unknown): value is string {
  return (
    typeof value === 'string' && value.trim().length > 0 && value.length <= 256
  );
}

export const ALL: APIRoute = ownerRoute(async (context, DB) => {
  const { request, url } = context;
  if (request.method !== 'GET' && request.method !== 'PUT') {
    return new Response(null, { status: 405, headers: { Allow: 'GET, PUT' } });
  }
  const store = createBudgetRecordStore(DB);
  if (request.method === 'GET') {
    const id = url.searchParams.get('id');
    if (!validId(id)) return json({ error: 'invalid note id' }, 400);
    const entry = await store.read<{ note?: string | null }>('notes', id, {
      includeTombstoned: true,
    });
    return json({
      note: entry ? { id: entry.id, note: entry.value.note ?? null } : null,
    });
  }

  const input: unknown = await request.json().catch(() => null);
  if (
    !input ||
    typeof input !== 'object' ||
    !('id' in input) ||
    !validId(input.id) ||
    !('note' in input) ||
    typeof input.note !== 'string' ||
    input.note.length > 40_000
  ) {
    return json(
      { error: 'expected a note id and text of at most 40,000 characters' },
      400,
    );
  }
  const { id, note } = input;
  await store.patch(
    'notes',
    id,
    { note },
    { create: { id, note }, revision: 'always' },
  );
  return json({ note: { id, note } });
});
