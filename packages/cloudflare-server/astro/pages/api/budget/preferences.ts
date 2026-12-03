import type { APIRoute } from 'astro';

import { bindings } from '#astro/bindings';
import { authorizeOwner, ownerConfigured } from '#astro/owner-session';

export const ALL: APIRoute = async context => {
  const { DB, SINGLE_USER_TOKEN } = bindings;
  if (!DB || !SINGLE_USER_TOKEN || !ownerConfigured(bindings)) {
    return new Response(null, { status: 503 });
  }
  const status = await authorizeOwner(context, SINGLE_USER_TOKEN);
  if (status !== 200) return new Response(null, { status });

  if (context.request.method === 'GET') {
    const { results } = await DB.prepare(`
      SELECT record_key AS id, json_extract(row_json, '$.value') AS value
      FROM budget_records WHERE table_name = 'preferences'
    `).all<{ id: string; value: string | null }>();
    return Response.json(
      {
        budgetType: 'envelope',
        ...Object.fromEntries(
          results
            .filter(row => row.value !== null)
            .map(({ id, value }) => [id, value]),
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
  await DB.batch([
    value === null
      ? DB.prepare(
          "DELETE FROM budget_records WHERE table_name = 'preferences' AND record_key = ?",
        ).bind(id)
      : DB.prepare(`INSERT INTO budget_records (table_name, record_key, row_json)
        VALUES ('preferences', ?1, json_object('id', ?1, 'value', ?2))
        ON CONFLICT (table_name, record_key) DO UPDATE SET row_json = excluded.row_json
        WHERE budget_records.row_json != excluded.row_json`).bind(id, value),
    DB.prepare(
      "UPDATE budget_revisions SET revision = revision + 1 WHERE id = 'hosted-budget' AND changes() > 0",
    ),
  ]);
  return new Response(null, { status: 204 });
};
