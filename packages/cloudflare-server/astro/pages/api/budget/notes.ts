import type { APIRoute } from 'astro';

import { json, ownerRoute } from '#astro/owner-route';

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
  if (request.method === 'GET') {
    const id = url.searchParams.get('id');
    if (!validId(id)) return json({ error: 'invalid note id' }, 400);
    const note = await DB.prepare(
      "SELECT record_key AS id, json_extract(row_json, '$.note') AS note FROM budget_records WHERE table_name = 'notes' AND record_key = ?",
    )
      .bind(id)
      .first<{ id: string; note: string }>();
    return json({ note });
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
  await DB.batch([
    DB.prepare(`
      INSERT INTO budget_records (table_name, record_key, row_json)
      VALUES ('notes', ?1, json_object('id', ?1, 'note', ?2))
      ON CONFLICT (table_name, record_key) DO UPDATE SET row_json = json_set(budget_records.row_json, '$.note', ?2)
    `).bind(id, note),
    DB.prepare(
      "UPDATE budget_revisions SET revision = revision + 1 WHERE id = 'hosted-budget'",
    ),
  ]);
  return json({ note: { id, note } });
});
