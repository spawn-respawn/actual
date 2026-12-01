import type { APIRoute } from 'astro';

import { bindings } from '#astro/bindings';
import { authorizeOwner, ownerConfigured } from '#astro/owner-session';

function json(
  body:
    | { error: string }
    | { note: { id: string; note: string | null } | null },
  status = 200,
) {
  return Response.json(body, {
    status,
    headers: {
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

function validId(value: unknown): value is string {
  return (
    typeof value === 'string' && value.trim().length > 0 && value.length <= 256
  );
}

export const ALL: APIRoute = async context => {
  const { request, url } = context;
  if (request.method !== 'GET' && request.method !== 'PUT') {
    return new Response(null, { status: 405, headers: { Allow: 'GET, PUT' } });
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
};
