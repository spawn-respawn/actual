// Miniflare supplies the Cloudflare virtual test module.
// oxlint-disable-next-line actual/no-extraneous-dependencies
import { applyD1Migrations, env } from 'cloudflare:test';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { applyBudgetAction } from '../src/budget/budget-actions';
import {
  parseAllocationEdit,
  setBudgetAllocation,
} from '../src/budget/budget-allocation';
import {
  changeBudgetCategory,
  parseCategoryChange,
  readBudgetCategories,
} from '../src/budget/budget-categories';
import { parseBudgetMonth, readBudgetMonth } from '../src/budget/budget-month';
import { moveBudgetMoney, parseBudgetMove } from '../src/budget/budget-move';
import { readLedger } from '../src/budget/ledger';
import {
  importLedgerStatement,
  readUndoableStatement,
  undoLedgerStatement,
} from '../src/budget/ledger-import';
import {
  readReconciliation,
  reconcileLedgerAccount,
} from '../src/budget/ledger-reconciliation';
import {
  readLedgerSplit,
  updateLedgerSplit,
} from '../src/budget/ledger-splits';
import {
  createLedgerTransfer,
  updateLedgerTransfer,
} from '../src/budget/ledger-transfers';
import { readLedgerUndo, undoLedgerChange } from '../src/budget/ledger-undo';
import { importRegisterStatement } from '../src/budget/register-statement';
import { changeRegisterTransactions } from '../src/budget/register-transactions';
import { changeTags, listTags } from '../src/budget/tag-management';
import {
  readBudgetActivity,
  readLedgerTransfer,
} from '../src/budget/transaction-reads';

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
DELETE FROM register_undo_rows;
DELETE FROM budget_statement_imports;
DELETE FROM budget_transactions;
DELETE FROM budget_payees;
DELETE FROM budget_accounts;
DELETE FROM budget_categories;
DELETE FROM budget_category_groups;
DELETE FROM budget_records;
UPDATE budget_revisions SET revision = 0;
UPDATE register_history_head SET revision = 0;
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

  it('creates a transfer, removes both sides and replays both changes', async () => {
    await DB.exec(
      `INSERT INTO budget_payees (id, name, transfer_acct) VALUES ('to-bank', '', 'bank'), ('to-invest', '', 'invest');`,
    );
    const added = await importRegisterStatement(DB, {
      account: 'bank',
      rows: [{ date: '2027-02-01', amount: -425, payee_name: 'Example' }],
    });
    const id = added?.added[0];
    if (!id) throw new Error('Expected a transaction ID');
    await changeRegisterTransactions(DB, {
      updated: [{ id, payeeId: 'to-invest', categoryId: 'food' }],
    });
    const getPair = () =>
      DB.prepare(`SELECT t.amount, t.category_id, p.amount AS other_amount, p.transferred_id AS back
      FROM budget_transactions t JOIN budget_transactions p ON p.id = t.transferred_id
      WHERE t.id = ? AND t.tombstone = 0 AND p.tombstone = 0`)
        .bind(id)
        .first();
    expect(await getPair()).toEqual({
      amount: -425,
      category_id: 'food',
      other_amount: 425,
      back: id,
    });
    await changeRegisterTransactions(DB, { deleted: [{ id }] });
    expect(await getPair()).toBeNull();
    async function replay(redo: boolean) {
      const entry = await readLedgerUndo(DB, redo);
      expect(entry).not.toBeNull();
      expect(await undoLedgerChange(DB, entry!.revision, redo)).toBe(true);
    }
    await replay(false);
    expect(await getPair()).not.toBeNull();
    await replay(false);
    expect(await getPair()).toBeNull();
    await replay(true);
    expect(await getPair()).not.toBeNull();
    await replay(true);
    expect(await getPair()).toBeNull();
  });

  it('bulk edits notes and cleared status on both sides of a transfer and undoes them together', async () => {
    const readPair = () =>
      DB.prepare(`SELECT id, notes, cleared, transferred_id, amount FROM budget_transactions
        WHERE id IN ('out', 'in') ORDER BY id`).all();
    const before = (await readPair()).results;
    await changeRegisterTransactions(DB, {
      updated: [
        { id: 'out', notes: 'Debit reviewed', cleared: true },
        { id: 'in', notes: 'Credit reviewed', cleared: true },
      ],
    });
    const after = (await readPair()).results;
    expect(after).toEqual([
      {
        id: 'in',
        notes: 'Credit reviewed',
        cleared: 1,
        transferred_id: 'out',
        amount: 300,
      },
      {
        id: 'out',
        notes: 'Debit reviewed',
        cleared: 1,
        transferred_id: 'in',
        amount: -300,
      },
    ]);

    const undo = await readLedgerUndo(DB, false);
    if (!undo) throw new Error('Expected an undo entry for the bulk edit');
    expect(await undoLedgerChange(DB, undo.revision, false)).toBe(true);
    expect((await readPair()).results).toEqual(before);

    const redo = await readLedgerUndo(DB, true);
    if (!redo) throw new Error('Expected a redo entry for the bulk edit');
    expect(await undoLedgerChange(DB, redo.revision, true)).toBe(true);
    expect((await readPair()).results).toEqual(after);

    await expect(
      changeRegisterTransactions(DB, {
        updated: [
          { id: 'out', amount: -500 },
          { id: 'in', cleared: false },
        ],
      }),
    ).rejects.toThrow('cannot edit both sides of a transfer in one batch');
    expect((await readPair()).results).toEqual(after);
  });

  it('removes split lines together and rejects a missing parent without a partial write', async () => {
    const result = await importRegisterStatement(DB, {
      account: 'bank',
      rows: [{ date: '2027-02-01', amount: -425, payee_name: 'Example' }],
    });
    const root = result?.added[0];
    if (!root) throw new Error('Expected a transaction ID');
    const existing = await DB.prepare(
      'SELECT id, amount FROM budget_transactions WHERE id = ?',
    )
      .bind(root)
      .first();
    expect(existing?.amount).toBe(-425);
    await expect(
      changeRegisterTransactions(DB, {
        updated: [{ id: root, isChild: true, parentId: 'missing' }],
      }),
    ).rejects.toThrow();
    expect(
      await DB.prepare('SELECT parent_id FROM budget_transactions WHERE id = ?')
        .bind(root)
        .first('parent_id'),
    ).toBeNull();
    await changeRegisterTransactions(DB, {
      deleted: [{ id: 'split' }, { id: 'food-leg' }],
    });
    expect(
      await DB.prepare(
        "SELECT count(*) AS n FROM budget_transactions WHERE (id = 'split' OR parent_id = 'split') AND tombstone = 0",
      ).first('n'),
    ).toBe(0);
  });

  it('previews duplicate statements without writing and preserves bank IDs', async () => {
    const request = {
      account: 'bank',
      reconcile: true,
      rows: [
        {
          date: '2027-02-01',
          amount: -425,
          payee_name: 'Example',
          imported_id: 'bank-001',
        },
      ],
    };
    expect(
      (await importRegisterStatement(DB, { ...request, preview: true }))
        ?.updatedPreview[0].ignored,
    ).toBe(false);
    expect(
      await DB.prepare(
        "SELECT id FROM budget_transactions WHERE financial_id = 'bank-001'",
      ).first(),
    ).toBeNull();
    expect((await importRegisterStatement(DB, request))?.added).toHaveLength(1);
    expect((await importRegisterStatement(DB, request))?.added).toEqual([]);
  });

  it('renames tags in transaction notes without rewriting escaped tags', async () => {
    await DB.prepare(
      "UPDATE budget_transactions SET notes = '#food ##food #foodie' WHERE id = 'food-leg'",
    ).run();
    const discovered = await changeTags(DB, { action: 'discover' });
    expect(discovered.status).toBe(200);
    const tags = await listTags(DB);
    const id = tags.find(row => row.tag === 'food')?.id;
    expect(id).toBeTruthy();
    expect(
      (await changeTags(DB, { action: 'rename', id, tag: 'groceries' })).status,
    ).toBe(200);
    expect(
      await DB.prepare(
        "SELECT notes FROM budget_transactions WHERE id = 'food-leg'",
      ).first('notes'),
    ).toBe('#groceries ##food #foodie');
  });

  it('copies, zeros and carries allocations without overwriting the other setting', async () => {
    expect(
      await applyBudgetAction(DB, { action: 'copy', month: '2027-01' }),
    ).toBe('ok');
    expect(
      await applyBudgetAction(DB, {
        action: 'carryover',
        month: '2027-01',
        category: 'food',
        flag: true,
      }),
    ).toBe('ok');
    const copied = await readBudgetMonth(DB, 202701);
    expect(copied.totals.budgeted).toBe(1500);
    expect(
      await applyBudgetAction(DB, { action: 'zero', month: '2027-01' }),
    ).toBe('ok');
    const zeroed = await readBudgetMonth(DB, 202701);
    expect(zeroed.totals.budgeted).toBe(0);
    expect(
      zeroed.groups
        .flatMap(group => group.categories)
        .find(row => row.id === 'food')?.carryover,
    ).toBe(true);
  });

  it('budgets average spending using months since the category first had activity', async () => {
    const result = await applyBudgetAction(
      DB,
      {
        action: 'average',
        month: '2027-01',
        count: 3,
        category: 'food',
      },
      new Date('2027-01-15T12:00:00Z'),
    );
    expect(result).toBe('ok');
    const january = await readBudgetMonth(DB, 202701);
    expect(
      january.groups
        .flatMap(group => group.categories)
        .find(row => row.id === 'food')?.budgeted,
    ).toBe(2000);
  });

  it('holds no more than To Budget and releases the hold in the following month', async () => {
    expect(
      await applyBudgetAction(DB, {
        action: 'hold',
        month: '2026-12',
        amount: 9000,
      }),
    ).toBe('ok');
    const december = await readBudgetMonth(DB, 202612);
    expect(december.summary).toMatchObject({ held: 8500, toBudget: 0 });
    const january = await readBudgetMonth(DB, 202701);
    expect(january.summary.fromLastMonth).toBe(8500);
    expect(
      await applyBudgetAction(DB, { action: 'reset-hold', month: '2026-12' }),
    ).toBe('ok');
    expect((await readBudgetMonth(DB, 202612)).summary.held).toBe(0);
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

  it('creates, renames, reorders, hides, moves and removes unused categories and groups', async () => {
    const group = await changeBudgetCategory(DB, {
      operation: 'create',
      entity: 'group',
      name: 'Household',
      groupId: null,
    });
    if (!group) throw new Error('Group was not created');
    const category = await changeBudgetCategory(DB, {
      operation: 'create',
      entity: 'category',
      name: 'Utilities',
      groupId: group,
    });
    if (!category) throw new Error('Category was not created');
    const rename = parseCategoryChange({
      operation: 'rename',
      entity: 'category',
      id: category,
      name: '  Electricity  ',
    });
    if (!rename) throw new Error('Invalid rename');
    await changeBudgetCategory(DB, rename);
    await changeBudgetCategory(DB, {
      operation: 'up',
      entity: 'group',
      id: group,
    });
    await changeBudgetCategory(DB, {
      operation: 'move',
      entity: 'category',
      id: category,
      groupId: 'expenses',
    });
    await changeBudgetCategory(DB, {
      operation: 'up',
      entity: 'category',
      id: category,
    });
    await changeBudgetCategory(DB, {
      operation: 'hide',
      entity: 'group',
      id: group,
    });
    await changeBudgetCategory(DB, {
      operation: 'hide',
      entity: 'category',
      id: category,
    });
    const [household, expenses] = await readBudgetCategories(DB);
    expect(household).toMatchObject({ id: group, hidden: 1, categories: [] });
    expect(expenses.categories.map(row => row.id)).toEqual([
      'clothes',
      category,
      'food',
    ]);
    expect(expenses.categories[1]).toMatchObject({
      name: 'Electricity',
      hidden: 1,
    });
    expect(
      await changeBudgetCategory(DB, {
        operation: 'show',
        entity: 'category',
        id: category,
      }),
    ).toBe(category);
    expect(
      await changeBudgetCategory(DB, {
        operation: 'delete',
        entity: 'category',
        id: category,
      }),
    ).toBe(category);
    expect(
      await changeBudgetCategory(DB, {
        operation: 'delete',
        entity: 'group',
        id: group,
      }),
    ).toBe(group);
    expect(await readBudgetCategories(DB)).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: 'expenses' })]),
    );
    expect((await readBudgetCategories(DB)).map(row => row.id)).not.toContain(
      group,
    );
  });

  it('protects historical activity and allocations and blocks moves across category types', async () => {
    expect(
      await changeBudgetCategory(DB, {
        operation: 'delete',
        entity: 'category',
        id: 'food',
      }),
    ).toBeNull();
    expect(
      await changeBudgetCategory(DB, {
        operation: 'delete',
        entity: 'group',
        id: 'expenses',
      }),
    ).toBeNull();
    expect(
      await changeBudgetCategory(DB, {
        operation: 'move',
        entity: 'category',
        id: 'food',
        groupId: 'income',
      }),
    ).toBeNull();
    expect(
      await changeBudgetCategory(DB, {
        operation: 'hide',
        entity: 'group',
        id: 'income',
      }),
    ).toBeNull();
    expect((await readBudgetMonth(DB, 202701)).revision).toBe(0);
    const group = await changeBudgetCategory(DB, {
      operation: 'create',
      entity: 'group',
      name: 'New group',
      groupId: null,
    });
    if (!group) throw new Error('Group was not created');
    await changeBudgetCategory(DB, {
      operation: 'move',
      entity: 'category',
      id: 'food',
      groupId: group,
    });
    const month = await readBudgetMonth(DB, 202612);
    expect(month.groups.find(row => row.id === group)?.totals).toMatchObject({
      budgeted: 1000,
      activity: -2000,
    });
    expect(month.summary).toMatchObject({ toBudget: 8300 });
  });

  it('reassigns split activity and merges both budget modes when deleting a category', async () => {
    const change = {
      operation: 'delete',
      entity: 'category',
      id: 'food',
      transferId: 'clothes',
    } as const;
    await DB.exec(
      `INSERT INTO budget_records VALUES ('reflect_budgets', 'food-jan-tracking', '{"month":202701,"category":"food","amount":700}');`,
    );
    expect(parseCategoryChange(change)).toEqual(change);
    expect(await changeBudgetCategory(DB, change)).toBe('food');
    const december = await readBudgetMonth(DB, 202612);
    expect(december.totals).toMatchObject({ budgeted: 1500, activity: -3000 });
    expect(
      december.groups.flatMap(group => group.categories).map(row => row.id),
    ).not.toContain('food');
    const january = await readBudgetMonth(DB, 202701);
    expect(january.groups.flatMap(group => group.categories)).toContainEqual(
      expect.objectContaining({
        id: 'clothes',
        budgeted: 2500,
        activity: -300,
      }),
    );
    expect(january.revision).toBe(1);
    expect(await changeBudgetCategory(DB, change)).toBeNull();
    await DB.exec(
      `INSERT INTO budget_records VALUES ('preferences', 'budgetType', '{"id":"budgetType","value":"tracking"}');`,
    );
    expect((await readBudgetMonth(DB, 202701)).totals.budgeted).toBe(700);
  });

  it('rejects invalid reassignment targets without modifying the budget', async () => {
    const change = {
      operation: 'delete',
      entity: 'category',
      id: 'food',
    } as const;
    const before = await readBudgetMonth(DB, 202612);
    for (const transferId of ['food', 'pay', 'missing']) {
      expect(
        await changeBudgetCategory(DB, { ...change, transferId }),
      ).toBeNull();
    }
    expect(await readBudgetMonth(DB, 202612)).toEqual(before);
  });

  it('reassigns all categories in an expense group and rejects destinations inside it', async () => {
    await DB.exec(`
      INSERT INTO budget_category_groups (id, name) VALUES ('other', 'Other');
      INSERT INTO budget_categories (id, name, category_group_id) VALUES ('target', 'Target', 'other');
      INSERT INTO budget_records VALUES ('zero_budgets', 'target-dec', '{"month":202612,"category":"target","amount":250}');
    `);
    const deletion = {
      operation: 'delete',
      entity: 'group',
      id: 'expenses',
    } as const;
    const before = await readBudgetMonth(DB, 202612);
    for (const transferId of ['food', 'pay', 'missing']) {
      expect(
        await changeBudgetCategory(DB, { ...deletion, transferId }),
      ).toBeNull();
    }
    expect(await readBudgetMonth(DB, 202612)).toEqual(before);
    const change = { ...deletion, transferId: 'target' };
    expect(parseCategoryChange(change)).toEqual(change);
    expect(await changeBudgetCategory(DB, change)).toBe('expenses');
    const after = await readBudgetMonth(DB, 202612);
    expect(after.groups.map(row => row.id)).toEqual(['other', 'income']);
    expect(after.groups[0].categories).toEqual([
      expect.objectContaining({
        id: 'target',
        budgeted: 1750,
        activity: -3000,
      }),
    ]);
    expect(after.summary).toEqual(before.summary);
    expect(after.revision).toBe(before.revision + 1);
  });

  it('lists the transactions behind the activity total for the selected category and month', async () => {
    const december = await readBudgetActivity(DB, 202612, 'food', 1);
    expect(december).toMatchObject({
      name: 'Food',
      count: 1,
      amount: -2000,
      hasNext: false,
      transactions: [{ id: 'food-leg', account: 'Bank', isSplit: 1 }],
    });
    expect(await readBudgetActivity(DB, 202701, 'clothes', 1)).toMatchObject({
      count: 1,
      amount: -300,
      transactions: [{ id: 'out' }],
    });
    expect(await readBudgetActivity(DB, 202701, 'food', 1)).toMatchObject({
      count: 0,
      amount: 0,
      transactions: [],
    });
    expect(await readBudgetActivity(DB, 202701, 'unknown', 1)).toBeNull();
  });

  it('keeps the full category total on every page of the drilldown', async () => {
    await DB.prepare(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 51)
      INSERT INTO budget_transactions (id, account_id, date, category_id, amount)
      SELECT printf('entry-%02d', i), 'bank', 20270131, 'food', -10 FROM n`).run();
    const first = await readBudgetActivity(DB, 202701, 'food', 1);
    const second = await readBudgetActivity(DB, 202701, 'food', 2);
    expect(first).toMatchObject({ count: 51, amount: -510, hasNext: true });
    expect(first?.transactions).toHaveLength(50);
    expect(second).toMatchObject({
      count: 51,
      amount: -510,
      hasNext: false,
      transactions: [{ id: 'entry-01' }],
    });
  });

  it('edits split lines without changing the register balance and rejects invalid or stale saves', async () => {
    const original = await readLedgerSplit(DB, 'split', 'bank');
    if (!original) throw new Error('Split was not editable');
    const register = await readLedger(DB, 'bank', '', 1);
    const lines = original.lines.map(line => ({
      ...line,
      amount: -1500,
      notes: 'Adjusted',
    }));
    expect(
      await updateLedgerSplit(DB, 'split', 'invest', original.revision, lines),
    ).toBe(false);
    expect(
      await updateLedgerSplit(
        DB,
        'split',
        'bank',
        original.revision,
        lines.slice(0, 1),
      ),
    ).toBe(false);
    expect(
      await updateLedgerSplit(
        DB,
        'split',
        'bank',
        original.revision,
        lines.map(line => ({ ...line, amount: -1400 })),
      ),
    ).toBe(false);
    expect(await readLedgerSplit(DB, 'split', 'bank')).toEqual(original);
    expect(
      await updateLedgerSplit(DB, 'split', 'bank', original.revision, lines),
    ).toBe(true);
    expect(
      await updateLedgerSplit(
        DB,
        'split',
        'bank',
        original.revision,
        original.lines,
      ),
    ).toBe(false);
    expect((await readLedger(DB, 'bank', '', 1)).account?.balance).toBe(
      register.account?.balance,
    );
    expect(await readBudgetActivity(DB, 202612, 'food', 1)).toMatchObject({
      amount: -1500,
      transactions: [{ notes: 'Adjusted' }],
    });
    expect(await readBudgetActivity(DB, 202612, 'clothes', 1)).toMatchObject({
      amount: -1500,
    });
  });

  it('updates both sides of a transfer and preserves its direction and budget category', async () => {
    const transfer = await readLedgerTransfer(DB, 'out', 'bank');
    if (!transfer) throw new Error('Transfer was not editable');
    const edit = {
      date: 20270102,
      amount: 750,
      notes: 'Adjusted',
      revision: transfer.revision,
    };
    expect(await updateLedgerTransfer(DB, 'out', 'invest', edit)).toBe(false);
    expect(await updateLedgerTransfer(DB, 'out', 'bank', edit)).toBe(true);
    expect(await updateLedgerTransfer(DB, 'out', 'bank', edit)).toBe(false);
    expect(await readLedgerTransfer(DB, 'out', 'bank')).toMatchObject({
      date: 20270102,
      amount: -750,
      notes: 'Adjusted',
    });
    expect(await readLedgerTransfer(DB, 'in', 'invest')).toMatchObject({
      date: 20270102,
      amount: 750,
      notes: '',
    });
    expect(await readBudgetActivity(DB, 202701, 'clothes', 1)).toMatchObject({
      amount: -750,
    });
    await DB.prepare(
      "UPDATE budget_transactions SET reconciled = 1 WHERE id = 'in'",
    ).run();
    expect(await readLedgerTransfer(DB, 'out', 'bank')).toBeNull();
  });

  it('reconciles cleared split transactions only when the statement matches', async () => {
    const date = 20261231;
    const preview = await readReconciliation(DB, 'bank', date);
    if (!preview) throw new Error('Account unavailable');
    expect(preview).toMatchObject({ balance: 7000, count: 2 });
    expect(
      await reconcileLedgerAccount(DB, 'bank', date, 7001, preview.revision),
    ).toBe(false);
    expect(await readReconciliation(DB, 'bank', date)).toEqual(preview);
    expect(
      await reconcileLedgerAccount(DB, 'bank', date, 7000, preview.revision),
    ).toBe(true);
    expect(await readReconciliation(DB, 'bank', date)).toMatchObject({
      balance: 7000,
      count: 0,
      revision: 1,
    });
    expect(await readLedgerSplit(DB, 'split', 'bank')).toBeNull();
    expect(
      (await readLedger(DB, 'bank', '', 1)).entries.find(
        row => row.id === 'out',
      )?.reconciled,
    ).toBe(0);
    expect(
      await reconcileLedgerAccount(
        DB,
        'bank',
        20270101,
        6700,
        preview.revision,
      ),
    ).toBe(false);
  });

  it('imports a CSV once and undoes only that import', async () => {
    const csv =
      'Date,Amount,Payee,Notes\r\n2027-01-02,-12.50,"Shop, Inc.",Example\r\n2027-01-03,3.00,Refund,\r\n';
    const before = (await readLedger(DB, 'bank', '', 1)).account?.balance;
    expect(
      await importLedgerStatement(DB, 'bank', 'Date,Amount\n2027-02-30,1.25'),
    ).toBeNull();
    const imported = await importLedgerStatement(DB, 'bank', csv);
    if (!imported) throw new Error('Expected imported entries');
    expect(imported.count).toBe(2);
    expect(await importLedgerStatement(DB, 'bank', csv)).toBe(false);
    const ledger = await readLedger(DB, 'bank', '', 1);
    expect(ledger.account?.balance).toBe(Number(before) - 950);
    expect(ledger.entries).toContainEqual(
      expect.objectContaining({
        payee: 'Shop, Inc.',
        cleared: 0,
        notes: 'Example',
      }),
    );
    expect(await readUndoableStatement(DB, 'bank')).toEqual(imported);
    expect(await undoLedgerStatement(DB, 'invest', imported.id)).toBe(false);
    expect(await undoLedgerStatement(DB, 'bank', imported.id)).toBe(true);
    expect(await undoLedgerStatement(DB, 'bank', imported.id)).toBe(false);
    expect((await readLedger(DB, 'bank', '', 1)).account?.balance).toBe(before);
    expect(await importLedgerStatement(DB, 'bank', csv)).toMatchObject({
      count: 2,
    });
  });

  it('blocks import undo after another budget write', async () => {
    const imported = await importLedgerStatement(
      DB,
      'bank',
      'Date,Amount\n2027-01-02,-5.00',
    );
    if (!imported) throw new Error('Expected imported entries');
    await setBudgetAllocation(DB, {
      month: '2027-01',
      category: 'food',
      mode: 'envelope',
      amount: 900,
    });
    expect(await readUndoableStatement(DB, 'bank')).toBeNull();
    expect(await undoLedgerStatement(DB, 'bank', imported.id)).toBe(false);
    expect((await readLedger(DB, 'bank', '', 1)).entries).toContainEqual(
      expect.objectContaining({ amount: -500, cleared: 0 }),
    );
  });

  it('creates reciprocal transfer entries and budgets only the on-budget leg', async () => {
    const input = {
      date: 20270201,
      amount: 1234,
      notes: 'Move savings',
      category: 'food',
    };
    expect(
      await createLedgerTransfer(DB, 'invest', 'bank', {
        ...input,
        category: null,
      }),
    ).toBe(false);
    expect(await createLedgerTransfer(DB, 'bank', 'bank', input)).toBe(false);
    expect(await createLedgerTransfer(DB, 'invest', 'bank', input)).toBe(true);
    const bank = (await readLedger(DB, 'bank', '', 1)).entries.find(
      row => row.notes === input.notes,
    );
    const investment = (await readLedger(DB, 'invest', '', 1)).entries.find(
      row => row.notes === input.notes,
    );
    expect(bank).toMatchObject({
      amount: 1234,
      category: 'Food',
      payee: 'Investments',
      cleared: 0,
    });
    expect(investment).toMatchObject({
      amount: -1234,
      category: null,
      payee: 'Bank',
      cleared: 0,
    });
    expect(await readLedgerTransfer(DB, bank?.id ?? '', 'bank')).toMatchObject({
      pairedId: investment?.id,
    });
    expect(await readBudgetActivity(DB, 202702, 'food', 1)).toMatchObject({
      amount: 1234,
    });
  });

  it('converts, resizes, and undoes splits without changing the parent total', async () => {
    const entry = await readLedgerSplit(DB, 'income', 'bank');
    if (!entry) throw new Error('Expected ordinary transaction');
    const line = (amount: number, id = '') => ({
      id,
      amount,
      category: 'pay',
      notes: '',
    });
    expect(
      await updateLedgerSplit(DB, 'income', 'bank', entry.revision, [
        line(6000),
        line(4000),
      ]),
    ).toBe(true);
    const split = await readLedgerSplit(DB, 'income', 'bank');
    if (!split) throw new Error('Expected converted split');
    expect(split.lines).toHaveLength(2);
    expect(
      await updateLedgerSplit(DB, 'income', 'bank', split.revision, [
        line(2000, split.lines[0].id),
        line(3000),
        line(5000),
      ]),
    ).toBe(true);
    const resized = await readLedgerSplit(DB, 'income', 'bank');
    expect(resized?.lines.map(row => row.amount)).toEqual([2000, 3000, 5000]);
    expect(await readBudgetActivity(DB, 202612, 'pay', 1)).toMatchObject({
      amount: 10000,
      count: 3,
    });
    expect(await readLedgerUndo(DB)).toMatchObject({ revision: 2 });
    expect(await undoLedgerChange(DB, 2)).toBe(true);
    expect(await undoLedgerChange(DB, 2)).toBe(false);
    expect((await readLedgerSplit(DB, 'income', 'bank'))?.lines).toEqual(
      split.lines,
    );
    expect(await readBudgetActivity(DB, 202612, 'pay', 1)).toMatchObject({
      amount: 10000,
      count: 2,
    });
  });

  it('changes both transfer accounts and restores the original pair on undo', async () => {
    await DB.exec(
      "INSERT INTO budget_accounts (id, name) VALUES ('other', 'Other'), ('extra', 'Extra');",
    );
    const transfer = await readLedgerTransfer(DB, 'out', 'bank');
    if (!transfer) throw new Error('Expected a transfer');
    const input = {
      date: 20270103,
      amount: 800,
      notes: '',
      revision: transfer.revision,
    };
    expect(
      await updateLedgerTransfer(DB, 'out', 'bank', {
        ...input,
        accounts: { selected: 'other', paired: 'invest', category: null },
      }),
    ).toBe(false);
    expect(
      await updateLedgerTransfer(DB, 'out', 'bank', {
        ...input,
        accounts: { selected: 'other', paired: 'extra', category: null },
      }),
    ).toBe(true);
    expect(await readLedgerTransfer(DB, 'out', 'other')).toMatchObject({
      amount: -800,
      pairedAccountId: 'extra',
      category: null,
    });
    expect(await readLedgerTransfer(DB, 'in', 'extra')).toMatchObject({
      amount: 800,
      pairedAccountId: 'other',
    });
    expect(await undoLedgerChange(DB, transfer.revision + 1)).toBe(true);
    const restored = await readLedgerTransfer(DB, 'out', 'bank');
    expect(restored).toMatchObject({
      amount: -300,
      pairedAccountId: 'invest',
      category: 'clothes',
    });
  });

  it('undoes reconciliation and rejects undo after a later budget write', async () => {
    const preview = await readReconciliation(DB, 'bank', 20261231);
    if (!preview) throw new Error('Expected an open account');
    expect(
      await reconcileLedgerAccount(
        DB,
        'bank',
        20261231,
        preview.balance,
        preview.revision,
      ),
    ).toBe(true);
    expect(await undoLedgerChange(DB, preview.revision + 1)).toBe(true);
    expect(await readReconciliation(DB, 'bank', 20261231)).toMatchObject({
      count: preview.count,
    });
    expect(
      await reconcileLedgerAccount(
        DB,
        'bank',
        20261231,
        preview.balance,
        preview.revision + 2,
      ),
    ).toBe(true);
    await setBudgetAllocation(DB, {
      month: '2026-12',
      mode: 'envelope',
      category: 'food',
      amount: 1212,
    });
    expect(await readLedgerUndo(DB)).toBeNull();
    expect(await undoLedgerChange(DB, preview.revision + 3)).toBe(false);
    expect(await readReconciliation(DB, 'bank', 20261231)).toMatchObject({
      count: 0,
    });
  });

  it('rejects invalid month input', () => {
    expect(parseBudgetMonth('2027-01')).toBe(202701);
    expect(parseBudgetMonth('2027-13')).toBeNull();
  });
});
