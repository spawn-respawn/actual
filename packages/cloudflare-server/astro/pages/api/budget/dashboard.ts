import type { APIRoute } from 'astro';

import { bindings } from '#astro/bindings';
import { authorizeOwner, ownerConfigured } from '#astro/owner-session';

async function authorized(context: Parameters<APIRoute>[0]) {
  const { DB, SINGLE_USER_TOKEN } = bindings;
  if (!DB || !SINGLE_USER_TOKEN || !ownerConfigured(bindings)) {
    return { error: 503 as const };
  }
  const status = await authorizeOwner(context, SINGLE_USER_TOKEN);
  return status === 200 ? { DB } : { error: status };
}

export const GET: APIRoute = async context => {
  const auth = await authorized(context);
  if ('error' in auth) return new Response(null, { status: auth.error });
  const table = context.url.searchParams.get('table');
  if (table !== 'dashboard' && table !== 'dashboard_pages') {
    return new Response(null, { status: 400 });
  }
  const { results } = await auth.DB.prepare(
    "SELECT record_key AS id, row_json FROM budget_records WHERE table_name = ? AND coalesce(json_extract(row_json, '$.tombstone'), 0) = 0",
  )
    .bind(table)
    .all<{ id: string; row_json: string }>();
  try {
    const data: Array<Record<string, unknown>> = results.map(row => ({
      ...(JSON.parse(row.row_json) as Record<string, unknown>),
      id: row.id,
    }));
    data.sort(
      (a, b) =>
        Number(a.y ?? 0) - Number(b.y ?? 0) ||
        Number(a.x ?? 0) - Number(b.x ?? 0),
    );
    return Response.json(
      { data },
      { headers: { 'Cache-Control': 'private, no-store' } },
    );
  } catch {
    return new Response(null, { status: 500 });
  }
};

export const POST: APIRoute = async context => {
  const auth = await authorized(context);
  if ('error' in auth) return new Response(null, { status: auth.error });
  const input: unknown = await context.request.json().catch(() => null);
  if (
    !input ||
    typeof input !== 'object' ||
    !('action' in input) ||
    typeof input.action !== 'string'
  ) {
    return new Response(null, { status: 400 });
  }
  const body = input as Record<string, unknown>;
  const DB = auth.DB;
  const put = (
    table: 'dashboard' | 'dashboard_pages',
    id: string,
    row: Record<string, unknown>,
  ) =>
    DB.prepare(
      'INSERT OR REPLACE INTO budget_records (table_name, record_key, row_json) VALUES (?, ?, ?)',
    ).bind(table, id, JSON.stringify({ ...row, id, tombstone: false }));
  const get = async (table: string, id: string) =>
    DB.prepare(
      "SELECT row_json FROM budget_records WHERE table_name = ? AND record_key = ? AND coalesce(json_extract(row_json, '$.tombstone'), 0) = 0",
    )
      .bind(table, id)
      .first<{ row_json: string }>();
  let statements: D1PreparedStatement[] = [];
  let result: unknown = null;
  switch (body.action) {
    case 'create-page': {
      if (typeof body.name !== 'string' || !body.name.trim()) {
        return new Response(null, { status: 400 });
      }
      const id = crypto.randomUUID();
      statements = [
        put('dashboard_pages', id, { name: body.name.trim().slice(0, 100) }),
      ];
      result = id;
      break;
    }
    case 'rename-page': {
      if (
        typeof body.id !== 'string' ||
        typeof body.name !== 'string' ||
        !body.name.trim()
      ) {
        return new Response(null, { status: 400 });
      }
      const old = await get('dashboard_pages', body.id);
      if (!old) return new Response(null, { status: 404 });
      let row: Record<string, unknown>;
      try {
        row = JSON.parse(old.row_json);
      } catch {
        return new Response(null, { status: 500 });
      }
      statements = [
        put('dashboard_pages', body.id, {
          ...row,
          name: body.name.trim().slice(0, 100),
        }),
      ];
      break;
    }
    case 'delete-page': {
      if (typeof body.id !== 'string') {
        return new Response(null, { status: 400 });
      }
      statements = [
        DB.prepare(
          "UPDATE budget_records SET row_json = json_set(row_json, '$.tombstone', 1) WHERE (table_name = 'dashboard_pages' AND record_key = ?) OR (table_name = 'dashboard' AND json_extract(row_json, '$.dashboard_page_id') = ?)",
        ).bind(body.id, body.id),
      ];
      break;
    }
    case 'update-widgets': {
      if (!Array.isArray(body.widgets)) {
        return new Response(null, { status: 400 });
      }
      for (const value of body.widgets) {
        if (!value || typeof value !== 'object') {
          return new Response(null, { status: 400 });
        }
        const row = value as Record<string, unknown>;
        const id = typeof row.id === 'string' ? row.id : crypto.randomUUID();
        statements.push(put('dashboard', id, row));
      }
      break;
    }
    case 'update-widget':
    case 'add-widget': {
      if (!body.widget || typeof body.widget !== 'object') {
        return new Response(null, { status: 400 });
      }
      const row = body.widget as Record<string, unknown>;
      const id = typeof row.id === 'string' ? row.id : crypto.randomUUID();
      statements = [put('dashboard', id, row)];
      result = id;
      break;
    }
    case 'remove-widget': {
      if (typeof body.id !== 'string') {
        return new Response(null, { status: 400 });
      }
      statements = [
        DB.prepare(
          "UPDATE budget_records SET row_json = json_set(row_json, '$.tombstone', 1) WHERE table_name = 'dashboard' AND record_key = ?",
        ).bind(body.id),
      ];
      break;
    }
    case 'copy-widget': {
      if (
        typeof body.id !== 'string' ||
        typeof body.targetDashboardPageId !== 'string'
      ) {
        return new Response(null, { status: 400 });
      }
      const old = await get('dashboard', body.id);
      if (!old) return new Response(null, { status: 404 });
      let row: Record<string, unknown>;
      try {
        row = JSON.parse(old.row_json);
      } catch {
        return new Response(null, { status: 500 });
      }
      const id = crypto.randomUUID();
      statements = [
        put('dashboard', id, {
          ...row,
          dashboard_page_id: body.targetDashboardPageId,
        }),
      ];
      result = id;
      break;
    }
    case 'reset-page': {
      if (typeof body.id !== 'string') {
        return new Response(null, { status: 400 });
      }
      statements = [
        DB.prepare(
          "UPDATE budget_records SET row_json = json_set(row_json, '$.tombstone', 1) WHERE table_name = 'dashboard' AND json_extract(row_json, '$.dashboard_page_id') = ?",
        ).bind(body.id),
      ];
      break;
    }
    default:
      return new Response(null, { status: 400 });
  }
  statements.push(
    DB.prepare(
      "UPDATE budget_revisions SET revision = revision + 1 WHERE id = 'hosted-budget'",
    ),
  );
  await DB.batch(statements);
  return Response.json(
    { result },
    { status: result && body.action === 'create-page' ? 201 : 200 },
  );
};
