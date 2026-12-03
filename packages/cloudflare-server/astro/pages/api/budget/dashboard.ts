import { DEFAULT_DASHBOARD_STATE } from '@actual-app/core/shared/dashboard';
import type { APIRoute } from 'astro';

import { bindings } from '#astro/bindings';
import { authorizeOwner, ownerConfigured } from '#astro/owner-session';

const widgetTypes = new Set([
  'net-worth-card',
  'cash-flow-card',
  'spending-card',
  'crossover-card',
  'budget-analysis-card',
  'markdown-card',
  'summary-card',
  'calendar-card',
  'formula-card',
  'custom-report',
  'sankey-card',
  'balance-forecast-card',
  'age-of-money-card',
  'monte-carlo-card',
]);

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function validId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 256;
}

function integer(value: unknown, min: number, max: number): value is number {
  return (
    typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value >= min &&
    value <= max
  );
}

function decodeWidget(row: Record<string, unknown>): Record<string, unknown> {
  if (typeof row.meta !== 'string') return row;
  try {
    return { ...row, meta: JSON.parse(row.meta) as unknown };
  } catch {
    return row;
  }
}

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
      ...(table === 'dashboard'
        ? decodeWidget(JSON.parse(row.row_json))
        : JSON.parse(row.row_json)),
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
  async function widgetWrite(value: unknown, isNew: boolean) {
    if (!record(value) || (!isNew && !validId(value.id))) return { error: 400 };
    const id = isNew ? crypto.randomUUID() : (value.id as string);
    const old = isNew ? null : await get('dashboard', id);
    if (!isNew && !old) return { error: 404 };
    let base: Record<string, unknown> = {};
    try {
      if (old) base = decodeWidget(JSON.parse(old.row_json));
    } catch {
      return { error: 500 };
    }
    const merged: Record<string, unknown> = { ...base, ...value };
    const {
      dashboard_page_id,
      type,
      width,
      height,
      meta = null,
      x,
      y,
    } = merged;
    if (
      !validId(dashboard_page_id) ||
      typeof type !== 'string' ||
      !widgetTypes.has(type) ||
      !integer(width, 1, 12) ||
      !integer(height, 1, 1000) ||
      (meta !== null && !record(meta)) ||
      (record(meta) && JSON.stringify(meta).length > 65536)
    ) {
      return { error: 400 };
    }
    if (!(await get('dashboard_pages', dashboard_page_id))) {
      return { error: 404 };
    }
    if (type === 'custom-report') {
      if (!record(meta) || !validId(meta.id)) return { error: 400 };
      if (!(await get('custom_reports', meta.id))) return { error: 404 };
    }
    if (
      type === 'markdown-card' &&
      (!record(meta) ||
        typeof meta.content !== 'string' ||
        (meta.text_align !== undefined &&
          !['left', 'center', 'right'].includes(String(meta.text_align))))
    ) {
      return { error: 400 };
    }

    let left = x;
    let top = y;
    if (isNew && x === undefined && y === undefined) {
      const last = await DB.prepare(`
        SELECT coalesce(max(json_extract(row_json, '$.y') + json_extract(row_json, '$.height')), 0) AS bottom
        FROM budget_records WHERE table_name = 'dashboard'
          AND json_extract(row_json, '$.dashboard_page_id') = ?
          AND coalesce(json_extract(row_json, '$.tombstone'), 0) = 0
      `)
        .bind(dashboard_page_id)
        .first<number>('bottom');
      left = 0;
      top = last ?? 0;
    }
    if (!integer(left, 0, 12 - width) || !integer(top, 0, 1000000)) {
      return { error: 400 };
    }
    return {
      id,
      statement: put('dashboard', id, {
        dashboard_page_id,
        type,
        width,
        height,
        meta,
        x: left,
        y: top,
      }),
    };
  }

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
      if (!Array.isArray(body.widgets) || body.widgets.length > 100) {
        return new Response(null, { status: 400 });
      }
      const ids = new Set<string>();
      for (const value of body.widgets) {
        if (!record(value) || !validId(value.id) || ids.has(value.id)) {
          return new Response(null, { status: 400 });
        }
        ids.add(value.id);
        const write = await widgetWrite(value, false);
        if (!write.statement) {
          return new Response(null, { status: write.error });
        }
        statements.push(write.statement);
      }
      break;
    }
    case 'update-widget':
    case 'add-widget': {
      const write = await widgetWrite(
        body.widget,
        body.action === 'add-widget',
      );
      if (!write.statement) return new Response(null, { status: write.error });
      statements = [write.statement];
      result = write.id;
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
      const { type, width, height, meta } = decodeWidget(row);
      const write = await widgetWrite(
        {
          type,
          width,
          height,
          meta,
          dashboard_page_id: body.targetDashboardPageId,
        },
        true,
      );
      if (!write.statement) return new Response(null, { status: write.error });
      statements = [write.statement];
      result = write.id;
      break;
    }
    case 'reset-page': {
      if (!validId(body.id)) return new Response(null, { status: 400 });
      if (!(await get('dashboard_pages', body.id))) {
        return new Response(null, { status: 404 });
      }
      const pageId = body.id;
      statements = [
        DB.prepare(
          "UPDATE budget_records SET row_json = json_set(row_json, '$.tombstone', 1) WHERE table_name = 'dashboard' AND json_extract(row_json, '$.dashboard_page_id') = ?",
        ).bind(pageId),
        ...DEFAULT_DASHBOARD_STATE.map(widget =>
          put('dashboard', crypto.randomUUID(), {
            ...widget,
            dashboard_page_id: pageId,
          }),
        ),
      ];
      break;
    }
    default:
      return new Response(null, { status: 400 });
  }
  if (!statements.length) return Response.json({ result });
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
