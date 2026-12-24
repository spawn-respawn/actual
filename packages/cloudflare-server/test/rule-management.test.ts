// Miniflare supplies the Cloudflare virtual test module.
// oxlint-disable-next-line actual/no-extraneous-dependencies
import { applyD1Migrations, env } from 'cloudflare:test';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  addPayeeRenameRule,
  addRule,
  applyRuleActions,
  applyRulesToAddedTransactions,
  deleteRule,
  deleteRules,
  getPayeeRuleCounts,
  getPayeeRules,
  getRule,
  listRules,
  runRules,
  updateRule,
  validateRule,
} from '../src/budget/rule-management';

const { DB, BUDGET_TEST_MIGRATIONS } = env as typeof env & {
  DB: D1Database;
  BUDGET_TEST_MIGRATIONS: Parameters<typeof applyD1Migrations>[1];
};

describe('hosted budget rules', () => {
  beforeAll(async () => {
    await applyD1Migrations(DB, BUDGET_TEST_MIGRATIONS);
  });

  beforeEach(async () => {
    const statements = [
      'DELETE FROM budget_transactions',
      'DELETE FROM budget_accounts',
      'DELETE FROM budget_categories',
      'DELETE FROM budget_category_groups',
      'DELETE FROM budget_payees',
      'DELETE FROM budget_records',
      'UPDATE budget_revisions SET revision = 0',
      "INSERT INTO budget_accounts (id, name, offbudget) VALUES ('bank', 'Bank', 0), ('invest', 'Investments', 1)",
      "INSERT INTO budget_category_groups (id, name, is_income) VALUES ('expenses', 'Expenses', 0)",
      "INSERT INTO budget_categories (id, name, category_group_id) VALUES ('food', 'Food', 'expenses'), ('clothes', 'Clothes', 'expenses')",
      "INSERT INTO budget_payees (id, name) VALUES ('store', 'Store')",
      "INSERT INTO budget_transactions (id, account_id, date, category_id, amount, notes) VALUES ('txn', 'bank', 20270101, 'food', -1000, 'old note')",
    ];
    await DB.batch(statements.map(sql => DB.prepare(sql)));
  });

  it('validates, creates, lists, updates, and tombstones rules', async () => {
    expect(validateRule({ conditions: [], actions: [] })).toMatchObject({
      error: { conditionErrors: expect.any(Array) },
    });
    const created = await addRule(DB, {
      stage: null,
      conditionsOp: 'and',
      conditions: [{ field: 'payee', op: 'is', value: 'store', type: 'id' }],
      actions: [{ op: 'set', field: 'category', value: 'food', type: 'id' }],
    });
    if ('error' in created) throw new Error('Expected a created rule');
    expect(await getRule(DB, created.id)).toEqual(created);
    expect(await listRules(DB)).toEqual([created]);

    const updated = await updateRule(DB, {
      ...created,
      stage: 'pre',
      actions: [{ op: 'append-notes', value: ' #tag' }],
    });
    expect(updated).toMatchObject({ id: created.id, stage: 'pre' });
    expect((await getRule(DB, created.id))?.actions[0].op).toBe('append-notes');
    expect(await deleteRule(DB, created.id)).toBe(true);
    expect(await getRule(DB, created.id)).toBeNull();
    expect(await deleteRules(DB, [created.id])).toEqual({
      someDeletionsFailed: true,
    });
  });

  it('protects rules linked to schedules from deletion', async () => {
    const rule = await addRule(DB, {
      stage: null,
      conditionsOp: 'and',
      conditions: [{ field: 'payee', op: 'is', value: 'store', type: 'id' }],
      actions: [{ op: 'set', field: 'category', value: 'food', type: 'id' }],
    });
    if ('error' in rule) throw new Error('Expected a created rule');
    await DB.prepare(
      `INSERT INTO budget_records VALUES ('schedules', 'schedule', ?)`,
    )
      .bind(
        JSON.stringify({
          id: 'schedule',
          name: 'Schedule',
          rule: rule.id,
          tombstone: 0,
        }),
      )
      .run();
    expect(await deleteRule(DB, rule.id)).toBe(false);
    expect(await getRule(DB, rule.id)).not.toBeNull();
  });

  it('supports payee rules, counts, and rename rules', async () => {
    const rule = await addRule(DB, {
      stage: null,
      conditionsOp: 'and',
      conditions: [
        { field: 'payee', op: 'oneOf', value: ['store'], type: 'id' },
      ],
      actions: [{ op: 'set', field: 'category', value: 'food', type: 'id' }],
    });
    if ('error' in rule) throw new Error('Expected a created rule');
    expect(await getPayeeRules(DB, 'store')).toEqual([rule]);
    expect(await getPayeeRuleCounts(DB)).toEqual({ store: 1 });

    const renameId = await addPayeeRenameRule(DB, ['STORE'], 'store');
    expect(await getRule(DB, renameId)).toMatchObject({
      stage: 'pre',
      conditions: [{ field: 'imported_payee', op: 'oneOf', value: ['STORE'] }],
      actions: [{ op: 'set', field: 'payee', value: 'store' }],
    });
    await addPayeeRenameRule(DB, ['SHOP'], 'store');
    expect((await getRule(DB, renameId))?.conditions[0].value).toEqual([
      'STORE',
      'SHOP',
    ]);
  });

  it('runs matching rules and applies actions to persisted transactions', async () => {
    await addRule(DB, {
      stage: null,
      conditionsOp: 'and',
      conditions: [
        { field: 'payee', op: 'is', value: 'store', type: 'id' },
        { field: 'amount', op: 'lt', value: 0, type: 'number' },
      ],
      actions: [
        { op: 'set', field: 'category', value: 'clothes', type: 'id' },
        { op: 'append-notes', value: ' #rule' },
      ],
    });
    const transaction = {
      id: 'txn',
      account: 'bank',
      payee: 'store',
      category: 'food',
      amount: -1000,
      date: '2027-01-01',
      notes: 'old note',
      cleared: true,
      reconciled: false,
    };
    expect(await runRules(DB, transaction)).toMatchObject({
      category: 'clothes',
      notes: 'old note #rule',
    });
    expect(
      await applyRuleActions(
        DB,
        [transaction],
        [
          { op: 'set', field: 'category', value: 'clothes', type: 'id' },
          { op: 'append-notes', value: ' #rule' },
        ],
      ),
    ).toMatchObject({ errors: [], updated: [expect.any(Object)] });
    expect(
      await DB.prepare(
        "SELECT category_id, notes FROM budget_transactions WHERE id = 'txn'",
      ).first(),
    ).toEqual({ category_id: 'clothes', notes: 'old note #rule' });
  });

  it('applies formula rule actions to persisted transactions', async () => {
    const created = await addRule(DB, {
      stage: null,
      conditionsOp: 'and',
      conditions: [
        { field: 'notes', op: 'contains', value: 'old note', type: 'string' },
      ],
      actions: [
        {
          op: 'set',
          field: 'notes',
          value: 'old note',
          options: {
            formula:
              '=CONCATENATE(UPPER(notes), " ", INTEGER_TO_AMOUNT(amount))',
          },
        },
      ],
    });
    if ('error' in created) throw new Error('Expected a created rule');
    const transaction = {
      id: 'txn',
      account: 'bank',
      payee: 'store',
      category: 'food',
      amount: -1000,
      date: '2027-01-01',
      notes: 'old note',
      cleared: true,
      reconciled: false,
    };
    expect((await runRules(DB, transaction)).notes).toBe('OLD NOTE -10');
    expect(
      await applyRuleActions(DB, [transaction], created.actions),
    ).toMatchObject({
      errors: [],
      updated: [expect.objectContaining({ notes: 'OLD NOTE -10' })],
    });
    expect(
      await DB.prepare(
        "SELECT notes FROM budget_transactions WHERE id = 'txn'",
      ).first(),
    ).toEqual({ notes: 'OLD NOTE -10' });
  });

  it('applies stored rules to newly added transaction rows', async () => {
    await addRule(DB, {
      stage: null,
      conditionsOp: 'and',
      conditions: [
        { field: 'notes', op: 'contains', value: 'rule match', type: 'string' },
      ],
      actions: [{ op: 'set', field: 'category', value: 'clothes', type: 'id' }],
    });
    const base = {
      id: 'new-txn',
      accountId: 'bank',
      payeeId: null,
      categoryId: null,
      date: 20270101,
      amount: -500,
      notes: 'rule match',
      importedDescription: null,
      financialId: null,
      sortOrder: null,
      tombstone: false,
      startingBalanceFlag: false,
      isParent: false,
      isChild: false,
      transferredId: null,
      cleared: false,
      reconciled: false,
    };
    const [applied] = await applyRulesToAddedTransactions(DB, [base]);
    expect(applied.categoryId).toBe('clothes');
    expect(applied.notes).toBe('rule match');
    const [unchanged] = await applyRulesToAddedTransactions(DB, [
      { ...base, id: 'other-txn', notes: 'no match' },
    ]);
    expect(unchanged.categoryId).toBeNull();
    expect(unchanged.notes).toBe('no match');
  });
});
