import { DEFAULT_DASHBOARD_STATE } from '@actual-app/core/shared/dashboard';
import type { APIRoute } from 'astro';

import { ownerRoute } from '#astro/owner-route';
import { createBudgetRecordStore } from '#server/budget/budget-record-store';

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

export const GET: APIRoute = ownerRoute(async (context, DB) => {
  const table = context.url.searchParams.get('table');
  if (table !== 'dashboard' && table !== 'dashboard_pages') {
    return new Response(null, { status: 400 });
  }
  const store = createBudgetRecordStore(DB);
  try {
    const entries = await store.list(table);
    const data: Array<Record<string, unknown>> = entries.map(
      ({ id, value }) => ({
        ...(table === 'dashboard' ? decodeWidget(value) : value),
        id,
      }),
    );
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
});

export const POST: APIRoute = ownerRoute(async (context, DB) => {
  const store = createBudgetRecordStore(DB);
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
  const put = (
    table: 'dashboard' | 'dashboard_pages',
    id: string,
    row: Record<string, unknown>,
  ) => store.statements.put(table, id, { ...row, id, tombstone: false });
  const get = async (
    table: 'dashboard' | 'dashboard_pages' | 'custom_reports',
    id: string,
  ) => (await store.read(table, id))?.value ?? null;
  async function widgetWrite(value: unknown, isNew: boolean) {
    if (!record(value) || (!isNew && !validId(value.id))) return { error: 400 };
    const id = isNew ? crypto.randomUUID() : (value.id as string);
    const old = isNew ? null : await get('dashboard', id);
    if (!isNew && !old) return { error: 404 };
    const base: Record<string, unknown> = old ? decodeWidget(old) : {};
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
      const dashboard = await store.list('dashboard', { onInvalid: 'skip' });
      const bottom = dashboard
        .filter(({ value: row }) => row.dashboard_page_id === dashboard_page_id)
        .reduce(
          (max, { value: row }) =>
            Math.max(max, Number(row.y ?? 0) + Number(row.height ?? 0)),
          0,
        );
      left = 0;
      top = bottom;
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
      statements = [
        put('dashboard_pages', body.id, {
          ...old,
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
        store.statements.tombstone('dashboard_pages', body.id),
        store.statements.tombstoneWhere(
          'dashboard',
          'dashboard_page_id',
          body.id,
        ),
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
      statements = [store.statements.tombstone('dashboard', body.id)];
      break;
    }
    case 'copy-widget': {
      if (
        typeof body.id !== 'string' ||
        typeof body.targetDashboardPageId !== 'string'
      ) {
        return new Response(null, { status: 400 });
      }
      const row = await get('dashboard', body.id);
      if (!row) return new Response(null, { status: 404 });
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
        store.statements.tombstoneWhere(
          'dashboard',
          'dashboard_page_id',
          pageId,
        ),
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
  await store.commit(statements);
  return Response.json(
    { result },
    { status: result && body.action === 'create-page' ? 201 : 200 },
  );
});
