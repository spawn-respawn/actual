// oxlint-disable-next-line actual/no-extraneous-dependencies
import { applyD1Migrations, env } from 'cloudflare:test';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createBudgetRecordStore } from '../src/budget/budget-record-store';

const { DB, BUDGET_TEST_MIGRATIONS } = env as typeof env & {
  DB: D1Database;
  BUDGET_TEST_MIGRATIONS: Parameters<typeof applyD1Migrations>[1];
};

describe('budget record store', () => {
  beforeAll(async () => {
    await applyD1Migrations(DB, BUDGET_TEST_MIGRATIONS);
  });

  beforeEach(async () => {
    await DB.exec(`
      DELETE FROM budget_records;
      UPDATE budget_revisions SET revision = 0 WHERE id = 'hosted-budget';
    `);
  });

  it('writes, patches, and tombstones records with one revision rule', async () => {
    const store = createBudgetRecordStore(DB);

    expect(await store.write('notes', 'n1', { id: 'n1', note: 'one' })).toBe(
      true,
    );
    expect(await store.getRevision()).toBe(1);
    expect(await store.read('notes', 'n1')).toEqual({
      id: 'n1',
      value: { id: 'n1', note: 'one' },
    });

    expect(
      await store.patch(
        'notes',
        'n1',
        { note: 'two' },
        { create: { id: 'n1', note: 'two' } },
      ),
    ).toBe(true);
    expect(await store.read('notes', 'n1')).toEqual({
      id: 'n1',
      value: { id: 'n1', note: 'two' },
    });
    expect(await store.getRevision()).toBe(2);

    expect(await store.tombstone('notes', 'n1')).toBe(true);
    expect(await store.read('notes', 'n1')).toBeNull();
    expect(
      await store.read('notes', 'n1', { includeTombstoned: true }),
    ).not.toBeNull();
    expect(await store.getRevision()).toBe(3);

    expect(await store.tombstone('notes', 'n1')).toBe(false);
    expect(await store.getRevision()).toBe(3);
  });

  it('gates revision bumps on actual changes when requested', async () => {
    const store = createBudgetRecordStore(DB);
    const startingRevision = await store.getRevision();

    await store.write(
      'preferences',
      'currency',
      { id: 'currency', value: 'USD' },
      { ifChanged: true, revision: 'if-changed' },
    );
    expect(await store.getRevision()).toBe(startingRevision + 1);

    await store.write(
      'preferences',
      'currency',
      { id: 'currency', value: 'USD' },
      { ifChanged: true, revision: 'if-changed' },
    );
    expect(await store.getRevision()).toBe(startingRevision + 1);

    expect(await store.remove('preferences', 'currency')).toBe(true);
    expect(await store.getRevision()).toBe(startingRevision + 2);

    expect(await store.remove('preferences', 'currency')).toBe(false);
    expect(await store.getRevision()).toBe(startingRevision + 2);
  });

  it('lists parsed records with ordering, tombstone filtering, and counts', async () => {
    const store = createBudgetRecordStore(DB);
    await store.commit([
      store.statements.put('preferences', 'b', {
        id: 'b',
        value: '2',
        sort_order: 2,
      }),
      store.statements.put('preferences', 'a', {
        id: 'a',
        value: '1',
        sort_order: 1,
      }),
      store.statements.put('preferences', 'c', {
        id: 'c',
        value: '3',
        sort_order: 1,
      }),
      store.statements.put('preferences', 'dead', {
        id: 'dead',
        value: '4',
        tombstone: 1,
      }),
    ]);

    expect(
      (await store.list('preferences', { orderBy: 'sort_order' })).map(
        entry => entry.id,
      ),
    ).toEqual(['a', 'c', 'b']);
    expect(
      (await store.list('preferences', { includeTombstoned: true })).map(
        entry => entry.id,
      ),
    ).toEqual(['a', 'b', 'c', 'dead']);
    expect(await store.count('preferences')).toBe(4);
    expect(await store.countByTable()).toEqual({ preferences: 4 });
    expect(await store.readAll()).toHaveLength(4);
  });

  it('composes tombstoneWhere with a conditional revision bump', async () => {
    const store = createBudgetRecordStore(DB);
    await store.commit([
      store.statements.put('dashboard', 'w1', {
        id: 'w1',
        dashboard_page_id: 'page-1',
      }),
      store.statements.put('dashboard', 'w2', {
        id: 'w2',
        dashboard_page_id: 'page-2',
      }),
    ]);
    const before = await store.getRevision();

    await store.commit(
      [
        store.statements.tombstoneWhere(
          'dashboard',
          'dashboard_page_id',
          'page-1',
        ),
      ],
      { revision: 'if-changed' },
    );
    expect(await store.read('dashboard', 'w1')).toBeNull();
    expect(await store.read('dashboard', 'w2')).not.toBeNull();
    expect(await store.getRevision()).toBe(before + 1);
  });
});
