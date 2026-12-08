// oxlint-disable-next-line actual/no-extraneous-dependencies
import { applyD1Migrations, env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';

import { ALL } from './pages/api/budget/sync-note';

const { DB, BUDGET_TEST_MIGRATIONS } = env as typeof env & {
  DB: D1Database;
  BUDGET_TEST_MIGRATIONS: Parameters<typeof applyD1Migrations>[1];
};

function send(id: string, body?: unknown, authenticated = true) {
  const url = new URL('https://actual.test/api/budget/sync-note');
  url.searchParams.set('id', id);
  const request = new Request(url, {
    method: body === undefined ? 'GET' : 'POST',
    headers: authenticated ? { Authorization: 'Bearer development-token' } : {},
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  // A Bearer request does not read cookies.
  const context = { request, url, cookies: { get: () => undefined } };
  return ALL(context as unknown as Parameters<typeof ALL>[0]);
}

describe('offline note replay', () => {
  beforeAll(async () => {
    await applyD1Migrations(DB, BUDGET_TEST_MIGRATIONS);
  });

  it('acknowledges an identical retry without overwriting a newer edit', async () => {
    const id = 'replayed-note';
    const initial = await send(id);
    expect(initial.ok).toBe(true);
    const { revision } = await initial.json<{ revision: number }>();
    const first = {
      operationId: crypto.randomUUID(),
      baseRevision: revision,
      id,
      note: 'first',
    };
    const applied = await send(id, first);
    expect(applied.status).toBe(200);
    await expect(applied.json()).resolves.toEqual({
      status: 'applied',
      revision: revision + 1,
    });

    expect(
      (
        await send(id, {
          ...first,
          operationId: crypto.randomUUID(),
          baseRevision: revision + 1,
          note: 'newer',
        })
      ).status,
    ).toBe(200);
    const retry = await send(id, first);
    expect(retry.status).toBe(200);
    await expect(retry.json()).resolves.toEqual({
      status: 'applied',
      revision: revision + 1,
    });

    const altered = await send(id, { ...first, note: 'changed payload' });
    expect(altered.status).toBe(409);
    await expect(altered.json()).resolves.toEqual({
      status: 'operation-id-reused',
    });
    const stale = await send(id, {
      ...first,
      operationId: crypto.randomUUID(),
    });
    expect(stale.status).toBe(409);
    await expect(stale.json()).resolves.toEqual({
      status: 'conflict',
      current: { revision: revision + 2, note: 'newer' },
    });
    await expect((await send(id)).json()).resolves.toEqual({
      revision: revision + 2,
      note: 'newer',
    });
  });

  it('does not expose note state without an owner session', async () => {
    expect((await send('private', undefined, false)).status).toBe(401);
  });
});
