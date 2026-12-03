import { beforeAll, describe, expect, it } from 'vitest';

import { bindings } from './bindings';
import { GET, POST } from './pages/api/budget/dashboard';

const { DB } = bindings;
if (!DB) throw new Error('Missing test DB binding');

function context(body?: unknown) {
  const url = new URL(
    'https://actual.test/api/budget/dashboard?table=dashboard',
  );
  const request = new Request(url, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { Authorization: 'Bearer development-token' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { url, request } as Parameters<typeof POST>[0];
}

describe('Astro dashboard widgets', () => {
  beforeAll(async () => {
    await DB.batch([
      DB.prepare(
        'CREATE TABLE IF NOT EXISTS budget_records (table_name TEXT, record_key TEXT, row_json TEXT, PRIMARY KEY (table_name, record_key))',
      ),
      DB.prepare(
        'CREATE TABLE IF NOT EXISTS budget_revisions (id TEXT PRIMARY KEY, revision INTEGER NOT NULL)',
      ),
      DB.prepare(
        "INSERT OR IGNORE INTO budget_revisions VALUES ('hosted-budget', 0)",
      ),
    ]);
  });

  it('preserves settings on layout updates and rejects an invalid batch in full', async () => {
    const createdPage = await POST(
      context({ action: 'create-page', name: 'Reports' }),
    );
    expect(createdPage.status).toBe(201);
    const { result: pageId } = await createdPage.json<{ result: string }>();
    const widget = {
      dashboard_page_id: pageId,
      type: 'markdown-card',
      width: 4,
      height: 2,
      meta: { content: 'Budget notes' },
    };
    const created = await POST(context({ action: 'add-widget', widget }));
    expect(created.status).toBe(200);
    const { result: id } = await created.json<{ result: string }>();
    const move = await POST(
      context({ action: 'update-widget', widget: { id, x: 3, y: 2 } }),
    );
    expect(move.status).toBe(200);
    const invalid = await POST(
      context({
        action: 'update-widgets',
        widgets: [
          { id, x: 0 },
          { id: 'missing', x: 9 },
        ],
      }),
    );
    expect(invalid.status).toBe(404);
    const response = await GET(context());
    const { data } = await response.json<{ data: unknown[] }>();
    expect(data).toContainEqual({
      ...widget,
      x: 3,
      y: 2,
      id,
      tombstone: false,
    });

    expect(
      (
        await POST(
          context({ action: 'add-widget', widget: { ...widget, x: 9, y: 2 } }),
        )
      ).status,
    ).toBe(400);
    expect(
      (
        await POST(
          context({
            action: 'add-widget',
            widget: {
              ...widget,
              type: 'custom-report',
              meta: { id: 'missing' },
            },
          }),
        )
      ).status,
    ).toBe(404);
    expect(
      (
        await POST(
          context({
            action: 'copy-widget',
            id,
            targetDashboardPageId: 'missing',
          }),
        )
      ).status,
    ).toBe(404);
  });
});
