// Miniflare supplies the Cloudflare virtual test module.
// oxlint-disable-next-line actual/no-extraneous-dependencies
import { applyD1Migrations, env } from 'cloudflare:test';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  parseAllocationEdit,
  setBudgetAllocation,
} from '../src/budget-allocation';
import { parseBudgetMonth, readBudgetMonth } from '../src/budget-month';
import { moveBudgetMoney, parseBudgetMove } from '../src/budget-move';

// The pool provides DB and the test migration data through runtime bindings.
const { DB, BUDGET_TEST_MIGRATIONS } = env as typeof env & {
  DB: D1Database;
  BUDGET_TEST_MIGRATIONS: Parameters<typeof applyD1Migrations>[1];
};

describe('D1 budget month', () => {
  beforeAll(async () => {
    await applyD1Migrations(DB, BUDGET_TEST_MIGRATIONS);
  });

  beforeEach(async () => {
    await DB.exec(`
DELETE FROM budget_transactions;
DELETE FROM budget_accounts;
DELETE FROM budget_categories;
DELETE FROM budget_category_groups;
DELETE FROM budget_records;
UPDATE budget_revisions SET revision = 0;
INSERT INTO budget_category_groups (id, name, is_income) VALUES ('expenses', 'Expenses', 0), ('income', 'Income', 1);
INSERT INTO budget_categories (id, name, category_group_id, is_income) VALUES ('food', 'Food', 'expenses', 0), ('clothes', 'Clothes', 'expenses', 0), ('pay', 'Pay', 'income', 1);
INSERT INTO budget_accounts (id, name, offbudget) VALUES ('bank', 'Bank', 0), ('invest', 'Investments', 1);
INSERT INTO budget_records VALUES ('category_mapping', 'food', '{"id":"food","transferId":"food"}');
INSERT INTO budget_records VALUES ('zero_budgets', 'food-dec', '{"month":202612,"category":"food","amount":1000,"carryover":1}'), ('zero_budgets', 'clothes-dec', '{"month":202612,"category":"clothes","amount":500,"carryover":0}'), ('zero_budgets', 'food-jan', '{"month":202701,"category":"food","amount":2500,"carryover":0}');
INSERT INTO budget_records VALUES ('zero_budget_months', '2026-12', '{"id":"2026-12","buffered":200}');
INSERT INTO budget_transactions (id, account_id, date, category_id, amount, is_parent, is_child, parent_id, tombstone) VALUES ('income', 'bank', 20261201, 'pay', 10000, 0, 0, NULL, 0), ('split', 'bank', 20261231, 'food', -3000, 1, 0, NULL, 0), ('food-leg', 'bank', 20261231, 'food', -2000, 0, 1, 'split', 0), ('clothes-leg', 'bank', 20261231, 'clothes', -1000, 0, 1, 'split', 0), ('dead-split', 'bank', 20270101, NULL, -700, 1, 0, NULL, 1), ('dead-leg', 'bank', 20270101, 'food', -700, 0, 1, 'dead-split', 0);
INSERT INTO budget_transactions (id, account_id, date, category_id, amount, transferred_id) VALUES ('out', 'bank', 20270101, 'clothes', -300, 'in'), ('in', 'invest', 20270101, 'clothes', 300, 'out');
    `);
  });

  it('carries selected overspending and counts only live split children and on-budget activity', async () => {
    const december = await readBudgetMonth(DB, 202612);
    expect(december.totals).toEqual({
      budgeted: 1500,
      activity: -3000,
      balance: -1500,
    });
    expect(december.summary).toMatchObject({
      available: 10000,
      held: 200,
      toBudget: 8300,
    });

    const january = await readBudgetMonth(DB, 202701);
    expect(january.totals).toEqual({
      budgeted: 2500,
      activity: -300,
      balance: 1200,
    });
    expect(
      january.groups.find(group => group.id === 'expenses')?.categories,
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'food', balance: 1500 }),
        expect.objectContaining({ id: 'clothes', balance: -300 }),
      ]),
    );
    expect(january.summary).toMatchObject({
      available: 8500,
      lastMonthOverspent: -500,
      toBudget: 5500,
    });

    const march = await readBudgetMonth(DB, 202703);
    expect(march.totals).toEqual({ budgeted: 0, activity: 0, balance: 1500 });
    expect(march.summary).toMatchObject({
      lastMonthOverspent: 0,
      toBudget: 5200,
    });
  });

  it('uses tracking allocations and carries only opted-in balances in tracking mode', async () => {
    await DB.exec(`
INSERT INTO budget_records VALUES ('preferences', 'budgetType', '{"id":"budgetType","value":"tracking"}');
INSERT INTO budget_records VALUES ('reflect_budgets', 'food-dec', '{"month":202612,"category":"food","amount":1000,"carryover":1}'), ('reflect_budgets', 'clothes-dec', '{"month":202612,"category":"clothes","amount":2000,"carryover":0}'), ('reflect_budgets', 'food-jan', '{"month":202701,"category":"food","amount":2500}'), ('reflect_budgets', 'pay-jan', '{"month":202701,"category":"pay","amount":5000}');
    `);
    const january = await readBudgetMonth(DB, 202701);
    expect(january.mode).toBe('tracking');
    expect(january.totals).toEqual({
      budgeted: 2500,
      activity: -300,
      balance: 1200,
    });
    expect(january.summary).toMatchObject({
      budgetedIncome: 5000,
      budgetedSavings: 2500,
      actualSavings: -300,
    });
  });

  it('updates an imported allocation in place, preserves carryover, and refreshes the next month', async () => {
    const edit = {
      month: '2026-12',
      category: 'food',
      amount: 1200,
      mode: 'envelope',
    } as const;
    expect(await setBudgetAllocation(DB, edit)).toBe(true);
    const december = await readBudgetMonth(DB, 202612);
    expect(december.summary).toMatchObject({ toBudget: 8100 });
    expect(december.groups.flatMap(group => group.categories)).toContainEqual(
      expect.objectContaining({
        id: 'food',
        budgeted: 1200,
        carryover: true,
        balance: -800,
      }),
    );
    const january = await readBudgetMonth(DB, 202701);
    expect(january.totals).toMatchObject({ balance: 1400 });
    expect(
      await DB.prepare('SELECT revision FROM budget_revisions').first(
        'revision',
      ),
    ).toBe(1);
    expect(
      await DB.prepare(
        "SELECT COUNT(*) AS total FROM budget_records WHERE table_name = 'zero_budgets'",
      ).first('total'),
    ).toBe(3);
  });

  it('creates and clears a tracking income allocation without touching the envelope budget', async () => {
    await DB.exec(
      `INSERT INTO budget_records VALUES ('preferences', 'budgetType', '{"id":"budgetType","value":"tracking"}');`,
    );
    const edit = {
      month: '2027-01',
      category: 'pay',
      amount: 5000,
      mode: 'tracking',
    } as const;
    expect(await setBudgetAllocation(DB, edit)).toBe(true);
    expect((await readBudgetMonth(DB, 202701)).summary).toMatchObject({
      budgetedIncome: 5000,
    });
    expect(await setBudgetAllocation(DB, { ...edit, amount: 0 })).toBe(true);
    expect((await readBudgetMonth(DB, 202701)).summary).toMatchObject({
      budgetedIncome: 0,
    });
    expect(
      await DB.prepare(
        "SELECT COUNT(*) AS total FROM budget_records WHERE table_name = 'reflect_budgets'",
      ).first('total'),
    ).toBe(1);
  });

  it('rejects missing categories, envelope income and stale mode without advancing revision', async () => {
    const edit = {
      month: '2027-01',
      category: 'food',
      amount: -100,
      mode: 'envelope',
    } as const;
    expect(parseAllocationEdit(edit)).toEqual(edit);
    expect(parseAllocationEdit({ ...edit, amount: 1.5 })).toBeNull();
    expect(
      await setBudgetAllocation(DB, { ...edit, category: 'missing' }),
    ).toBe(false);
    expect(await setBudgetAllocation(DB, { ...edit, category: 'pay' })).toBe(
      false,
    );
    expect(await setBudgetAllocation(DB, { ...edit, mode: 'tracking' })).toBe(
      false,
    );
    expect(
      await DB.prepare('SELECT revision FROM budget_revisions').first(
        'revision',
      ),
    ).toBe(0);
  });

  it('moves money into an unbudgeted category without changing To Budget', async () => {
    const input = {
      month: '2027-01',
      from: 'food',
      to: 'clothes',
      amount: 500,
    };
    expect(await moveBudgetMoney(DB, input)).toBe(500);
    const january = await readBudgetMonth(DB, 202701);
    expect(january.summary).toMatchObject({ toBudget: 5500 });
    expect(january.totals).toEqual({
      budgeted: 2500,
      activity: -300,
      balance: 1200,
    });
    expect(january.groups.flatMap(group => group.categories)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'food', budgeted: 2000, balance: 1000 }),
        expect.objectContaining({ id: 'clothes', budgeted: 500, balance: 200 }),
      ]),
    );
    expect((await readBudgetMonth(DB, 202702)).totals.balance).toBe(1200);
    expect(
      await DB.prepare('SELECT revision FROM budget_revisions').first(
        'revision',
      ),
    ).toBe(1);
  });

  it('preserves imported carryover and rejects moves without writing either side', async () => {
    const input = {
      month: '2026-12',
      from: 'food',
      to: 'clothes',
      amount: 200,
    };
    expect(parseBudgetMove({ ...input, amount: 0 })).toBeNull();
    expect(parseBudgetMove({ ...input, to: 'food' })).toBeNull();
    expect(await moveBudgetMoney(DB, { ...input, to: 'missing' })).toBe(0);
    expect(await moveBudgetMoney(DB, { ...input, to: 'pay' })).toBe(0);
    expect(await moveBudgetMoney(DB, { ...input, amount: 2 ** 51 - 1 })).toBe(
      0,
    );
    expect(
      await DB.prepare('SELECT revision FROM budget_revisions').first(
        'revision',
      ),
    ).toBe(0);
    expect(await moveBudgetMoney(DB, input)).toBe(200);
    expect(
      (await readBudgetMonth(DB, 202612)).groups.flatMap(
        group => group.categories,
      ),
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'food', budgeted: 800, carryover: true }),
        expect.objectContaining({ id: 'clothes', budgeted: 700 }),
      ]),
    );
    await DB.exec(
      `INSERT INTO budget_records VALUES ('preferences', 'budgetType', '{"id":"budgetType","value":"tracking"}');`,
    );
    expect(await moveBudgetMoney(DB, input)).toBe(0);
    expect(
      await DB.prepare('SELECT revision FROM budget_revisions').first(
        'revision',
      ),
    ).toBe(1);
  });

  it('moves money out of To Budget up to the available amount and can return it', async () => {
    const month = '2027-01';
    expect(
      await moveBudgetMoney(DB, {
        month,
        from: 'to-budget',
        to: 'food',
        amount: 6000,
      }),
    ).toBe(5500);
    expect((await readBudgetMonth(DB, 202701)).summary.toBudget).toBe(0);
    expect(
      await moveBudgetMoney(DB, {
        month,
        from: 'to-budget',
        to: 'food',
        amount: 1,
      }),
    ).toBe(0);
    expect(
      await moveBudgetMoney(DB, {
        month,
        from: 'food',
        to: 'to-budget',
        amount: 500,
      }),
    ).toBe(500);
    const january = await readBudgetMonth(DB, 202701);
    expect(january.summary.toBudget).toBe(500);
    expect(january.totals.budgeted).toBe(7500);
    expect(january.revision).toBe(2);
  });

  it('covers a category in part from another category and finishes from To Budget', async () => {
    const cover = {
      month: '2027-01',
      action: 'cover',
      from: 'food',
      to: 'clothes',
    } as const;
    expect(parseBudgetMove(cover)).toEqual(cover);
    expect(await moveBudgetMoney(DB, { ...cover, amount: 125 })).toBe(125);
    expect(
      await moveBudgetMoney(DB, { ...cover, from: 'to-budget', amount: 1000 }),
    ).toBe(175);
    expect(await moveBudgetMoney(DB, cover)).toBe(0);
    const january = await readBudgetMonth(DB, 202701);
    expect(january.summary.toBudget).toBe(5325);
    expect(january.groups.flatMap(group => group.categories)).toContainEqual(
      expect.objectContaining({ id: 'clothes', balance: 0 }),
    );
    expect(january.revision).toBe(2);
  });

  it('covers an overbudgeted month without spending more than the source balance', async () => {
    const month = '2027-01';
    await setBudgetAllocation(DB, {
      month,
      category: 'clothes',
      mode: 'envelope',
      amount: 8000,
    });
    const cover = {
      month,
      action: 'cover',
      from: 'food',
      to: 'to-budget',
    } as const;
    expect(await moveBudgetMoney(DB, cover)).toBe(1500);
    expect((await readBudgetMonth(DB, 202701)).summary.toBudget).toBe(-1000);
    expect(await moveBudgetMoney(DB, cover)).toBe(0);
    expect(await moveBudgetMoney(DB, { ...cover, from: 'clothes' })).toBe(1000);
    expect((await readBudgetMonth(DB, 202701)).summary.toBudget).toBe(0);
  });

  it('does not let concurrent requests spend the same To Budget funds twice', async () => {
    const move = { month: '2027-01', from: 'to-budget', amount: 5500 };
    const results = await Promise.all([
      moveBudgetMoney(DB, { ...move, to: 'food' }),
      moveBudgetMoney(DB, { ...move, to: 'clothes' }),
    ]);
    expect(results.sort((a, b) => a - b)).toEqual([0, 5500]);
    expect((await readBudgetMonth(DB, 202701)).summary.toBudget).toBe(0);
  });

  it('appends actual movement amounts to imported month notes without logging rejected moves', async () => {
    await DB.exec(
      `INSERT INTO budget_records VALUES ('notes', 'budget-2027-01', '{"id":"budget-2027-01","note":"Keep this note"}');`,
    );
    const move = {
      month: '2027-01',
      from: 'to-budget',
      to: 'food',
      amount: 6000,
    };
    expect(await moveBudgetMoney(DB, move)).toBe(5500);
    expect(await moveBudgetMoney(DB, move)).toBe(0);
    expect(
      await moveBudgetMoney(DB, {
        month: move.month,
        from: 'food',
        to: 'clothes',
        action: 'cover',
      }),
    ).toBe(300);
    const january = await readBudgetMonth(DB, 202701);
    const lines = january.note.split('\n');
    expect(lines).toHaveLength(3);
    expect(lines[0]).toBe('Keep this note');
    expect(lines[1]).toMatch(/^- Reassigned 55\.00 from To Budget → Food on /);
    expect(lines[2]).toMatch(/^- Reassigned 3\.00 from Food → Clothes on /);
    expect((await readBudgetMonth(DB, 202612)).note).toBe('');
  });

  it('rolls back the allocations when the movement note cannot be written', async () => {
    const before = await readBudgetMonth(DB, 202701);
    await DB.exec(
      `CREATE TRIGGER reject_movement_note BEFORE INSERT ON budget_records WHEN NEW.table_name = 'notes' BEGIN SELECT RAISE(ABORT, 'note write failed'); END;`,
    );
    try {
      await expect(
        moveBudgetMoney(DB, {
          month: '2027-01',
          from: 'food',
          to: 'clothes',
          amount: 500,
        }),
      ).rejects.toThrow('note write failed');
      expect(await readBudgetMonth(DB, 202701)).toEqual(before);
    } finally {
      await DB.exec('DROP TRIGGER reject_movement_note');
    }
  });

  it('rejects invalid month input', () => {
    expect(parseBudgetMonth('2027-01')).toBe(202701);
    expect(parseBudgetMonth('2027-13')).toBeNull();
  });
});
