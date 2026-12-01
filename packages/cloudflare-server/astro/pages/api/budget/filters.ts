import type { APIRoute } from 'astro';

import { bindings } from '#astro/bindings';
import { authorizeOwner, ownerConfigured } from '#astro/owner-session';

export const GET: APIRoute = async context => {
  const { DB, SINGLE_USER_TOKEN } = bindings;
  if (!DB || !SINGLE_USER_TOKEN || !ownerConfigured(bindings)) {
    return new Response(null, { status: 503 });
  }
  const status = await authorizeOwner(context, SINGLE_USER_TOKEN);
  if (status !== 200) return new Response(null, { status });
  const { results } = await DB.prepare(
    "SELECT record_key AS id, row_json FROM budget_records WHERE table_name = 'transaction_filters' AND coalesce(json_extract(row_json, '$.tombstone'), 0) = 0",
  ).all<{ id: string; row_json: string }>();
  try {
    const data = results.map(({ id, row_json }) => {
      const row = JSON.parse(row_json) as Record<string, unknown>;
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
};

export const POST: APIRoute = async context => {
  const { DB, SINGLE_USER_TOKEN } = bindings;
  if (!DB || !SINGLE_USER_TOKEN || !ownerConfigured(bindings)) {
    return new Response(null, { status: 503 });
  }
  const status = await authorizeOwner(context, SINGLE_USER_TOKEN);
  if (status !== 200) return new Response(null, { status });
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
    const result = await DB.prepare(
      "UPDATE budget_records SET row_json = json_set(row_json, '$.tombstone', 1) WHERE table_name = 'transaction_filters' AND record_key = ? AND coalesce(json_extract(row_json, '$.tombstone'), 0) = 0",
    )
      .bind(id)
      .run();
    if (result.meta.changes) {
      await DB.prepare(
        "UPDATE budget_revisions SET revision = revision + 1 WHERE id = 'hosted-budget'",
      ).run();
    }
    return new Response(null, { status: result.meta.changes ? 204 : 404 });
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
  const exists = await DB.prepare(
    "SELECT 1 AS found FROM budget_records WHERE table_name = 'transaction_filters' AND record_key = ? AND coalesce(json_extract(row_json, '$.tombstone'), 0) = 0",
  )
    .bind(id)
    .first();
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
  await DB.batch([
    DB.prepare(
      "INSERT OR REPLACE INTO budget_records (table_name, record_key, row_json) VALUES ('transaction_filters', ?, ?)",
    ).bind(id, JSON.stringify(row)),
    DB.prepare(
      "UPDATE budget_revisions SET revision = revision + 1 WHERE id = 'hosted-budget'",
    ),
  ]);
  return Response.json({ id }, { status: action === 'create' ? 201 : 200 });
};
