// Miniflare supplies the Cloudflare virtual test module.
// oxlint-disable-next-line actual/no-extraneous-dependencies
import { applyD1Migrations, env } from 'cloudflare:test';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  isCategoryTransferRequired,
  sortBudgetCategories,
} from '../src/budget/budget-categories';
import { generateD1Forecast } from '../src/budget/forecast';
import {
  mergeRegisterTransactions,
  moveRegisterTransaction,
} from '../src/budget/register-maintenance';
import { importRegisterStatement } from '../src/budget/register-statement';
import { addRule } from '../src/budget/rule-management';
import { saveSchedule } from '../src/budget/schedule-post';

const { DB, BUDGET_TEST_MIGRATIONS } = env as typeof env & {
  DB: D1Database;
  BUDGET_TEST_MIGRATIONS: Parameters<typeof applyD1Migrations>[1];
};

describe('hosted report and register parity', () => {
  beforeAll(async () => {
    await applyD1Migrations(DB, BUDGET_TEST_MIGRATIONS);
  });

  beforeEach(async () => {
    await DB.exec(`
      DELETE FROM register_undo_rows;
      DELETE FROM budget_transactions;
      DELETE FROM budget_payees;
      DELETE FROM budget_accounts;
      DELETE FROM budget_categories;
      DELETE FROM budget_category_groups;
      DELETE FROM budget_records;
      UPDATE budget_revisions SET revision = 0;
      UPDATE register_history_head SET revision = 0;
      INSERT INTO budget_category_groups (id, name, is_income) VALUES ('expenses', 'Expenses', 0), ('income', 'Income', 1);
      INSERT INTO budget_categories (id, name, category_group_id, is_income) VALUES ('food', 'Food', 'expenses', 0), ('pay', 'Pay', 'income', 1);
      INSERT INTO budget_accounts (id, name, offbudget, sort_order) VALUES ('bank', 'Bank', 0, 1), ('invest', 'Investments', 1, 2);
    `);
  });

  it('generates schedule and tracking forecasts from D1 data', async () => {
    await DB.prepare(
      `INSERT INTO budget_transactions (id, account_id, date, amount, cleared)
       VALUES ('opening', 'bank', 20260101, 100000, 1)`,
    ).run();
    const scheduleId = await saveSchedule(
      DB,
      {
        name: 'Rent',
        conditions: [
          { field: 'account', op: 'is', value: 'bank' },
          { field: 'payee', op: 'is', value: null },
          { field: 'amount', op: 'is', value: -1000 },
          {
            field: 'date',
            op: 'is',
            value: { frequency: 'monthly', start: '2026-02-01' },
          },
        ],
      },
      undefined,
      new Date('2026-01-15T12:00:00Z'),
    );
    if (!scheduleId) throw new Error('Expected schedule');
    const forecast = await generateD1Forecast(DB, {
      accountIds: ['bank'],
      startDate: '2026-02-01',
      endDate: '2026-03-02',
    });
    const byDate = Object.fromEntries(
      forecast.dataPoints.map(point => [point.date, point.balance]),
    );
    expect(byDate['2026-02-01']).toBe(99000);
    expect(byDate['2026-03-01']).toBe(98000);
    expect(forecast.dataPoints).toHaveLength(30);

    await DB.prepare(
      'INSERT OR REPLACE INTO budget_records VALUES (\'preferences\', \'budgetType\', \'{"id":"budgetType","value":"envelope"}\')',
    ).run();
    await expect(
      generateD1Forecast(DB, {
        source: 'tracking-budget',
        startDate: '2026-03-01',
        endDate: '2026-03-31',
      }),
    ).rejects.toThrow('Tracking Budget file');
  });

  it('applies rules and payee normalization while importing, and matches existing rows', async () => {
    await addRule(DB, {
      stage: null,
      conditionsOp: 'and',
      conditions: [
        { field: 'imported_payee', op: 'contains', value: 'nintendo' },
      ],
      actions: [{ op: 'set', field: 'category', value: 'food' }],
    });
    const first = await importRegisterStatement(DB, {
      account: 'bank',
      reconcile: true,
      rows: [
        {
          date: '2026-02-01',
          amount: -425,
          payee_name: 'Nintendo Store New York NY',
          imported_id: 'bank-1',
        },
      ],
    });
    expect(first?.added).toHaveLength(1);
    const transaction = await DB.prepare(
      `SELECT t.amount, t.category_id, t.imported_description, p.name AS payee
       FROM budget_transactions t LEFT JOIN budget_payees p ON p.id = t.payee_id
       WHERE t.id = ?`,
    )
      .bind(first!.added[0])
      .first();
    expect(transaction).toEqual({
      amount: -425,
      category_id: 'food',
      imported_description: 'Nintendo Store New York Ny',
      payee: 'Nintendo Store New York Ny',
    });

    const second = await importRegisterStatement(DB, {
      account: 'bank',
      reconcile: true,
      rows: [
        {
          date: '2026-02-01',
          amount: -425,
          payee_name: 'Nintendo Store New York NY',
          imported_id: 'bank-1',
          notes: 'matched note',
        },
      ],
    });
    expect(second?.added).toEqual([]);
    expect(second?.updated).toHaveLength(1);
    expect(
      await DB.prepare(
        'SELECT notes, imported_description FROM budget_transactions',
      ).first('notes'),
    ).toBe('matched note');

    const original = await importRegisterStatement(DB, {
      account: 'bank',
      reconcile: true,
      opts: { payeeNameNormalization: 'original' },
      rows: [
        {
          date: '2026-01-01',
          amount: -100,
          payee_name: '  grocery store  ',
          imported_id: 'bank-2',
        },
      ],
    });
    expect(original?.added).toHaveLength(1);
    expect(
      await DB.prepare(
        "SELECT name FROM budget_payees WHERE name = 'grocery store'",
      ).first(),
    ).toEqual({ name: 'grocery store' });
  });

  it('reorders and merges registered transactions atomically', async () => {
    await DB.prepare(
      `INSERT INTO budget_transactions (id, account_id, date, amount, notes, sort_order)
       VALUES ('a', 'bank', 20260201, -100, 'A', 1000),
              ('b', 'bank', 20260202, -100, 'B', 900),
              ('c', 'bank', 20260201, -100, 'C', 800)`,
    ).run();
    await moveRegisterTransaction(DB, {
      id: 'c',
      accountId: 'bank',
      targetId: null,
    });
    const order = await DB.prepare(
      'SELECT id, sort_order FROM budget_transactions ORDER BY sort_order DESC, id',
    ).all<{ id: string; sort_order: number }>();
    expect(order.results.map(row => row.id)).toEqual(['c', 'a', 'b']);

    const kept = await mergeRegisterTransactions(DB, ['a', 'b']);
    expect(kept).toBe('a');
    const remaining = await DB.prepare(
      'SELECT id, notes FROM budget_transactions WHERE tombstone = 0 ORDER BY id',
    ).all<{ id: string; notes: string }>();
    expect(remaining.results).toEqual([
      { id: 'a', notes: 'A' },
      { id: 'c', notes: 'C' },
    ]);
  });

  it('detects categories that need a transfer and sorts only one group', async () => {
    expect(await isCategoryTransferRequired(DB, 'food')).toBe(false);
    await DB.batch([
      DB.prepare(
        `INSERT INTO budget_categories
         (id, name, category_group_id, is_income, sort_order, tombstone)
         VALUES ('restaurants', 'Restaurants', 'expenses', 0, 1, 0),
                ('groceries', 'Groceries', 'expenses', 0, 2, 0),
                ('doctor', 'Doctor', 'expenses', 0, 3, 0),
                ('old-food', 'Old Food', 'expenses', 0, 4, 1)`,
      ),
      DB.prepare(
        `INSERT INTO budget_records (table_name, record_key, row_json)
         VALUES ('zero_budgets', '202601-food',
                 '{"month":202601,"category":"food","amount":100,"carryover":0}')`,
      ),
      DB.prepare(
        `INSERT INTO budget_records (table_name, record_key, row_json)
         VALUES ('category_mapping', 'old-food',
                 '{"id":"old-food","transferId":"food"}')`,
      ),
      DB.prepare(
        `INSERT INTO budget_transactions (id, account_id, category_id, amount)
         VALUES ('aliased-food', 'bank', 'old-food', -100)`,
      ),
    ]);
    expect(await isCategoryTransferRequired(DB, 'food')).toBe(true);

    expect(await sortBudgetCategories(DB, 'expenses', 'asc')).toBe(true);
    await expect(
      DB.prepare(
        `SELECT id FROM budget_categories
         WHERE category_group_id = 'expenses' AND tombstone = 0
         ORDER BY sort_order, id`,
      ).all<{ id: string }>(),
    ).resolves.toMatchObject({
      results: [
        { id: 'doctor' },
        { id: 'food' },
        { id: 'groceries' },
        { id: 'restaurants' },
      ],
    });
    expect(await sortBudgetCategories(DB, 'expenses', 'desc')).toBe(true);
    await expect(
      DB.prepare(
        `SELECT id FROM budget_categories
         WHERE category_group_id = 'expenses' AND tombstone = 0
         ORDER BY sort_order, id`,
      ).all<{ id: string }>(),
    ).resolves.toMatchObject({
      results: [
        { id: 'restaurants' },
        { id: 'groceries' },
        { id: 'food' },
        { id: 'doctor' },
      ],
    });
  });
});
