// oxlint-disable-next-line actual/no-extraneous-dependencies
import { env } from 'cloudflare:test';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { Env as WorkerEnv } from '../src/index';
import { executeAqlQuery } from '../src/report-query';

const DB = (env as unknown as WorkerEnv).DB;

describe('D1 report query execution', () => {
  beforeAll(async () => {
    await DB.batch([
      DB.prepare(
        'CREATE TABLE IF NOT EXISTS budget_accounts (id TEXT PRIMARY KEY, name TEXT, offbudget INTEGER, closed INTEGER, sort_order REAL, tombstone INTEGER)',
      ),
      DB.prepare(
        'CREATE TABLE IF NOT EXISTS budget_categories (id TEXT PRIMARY KEY, name TEXT, category_group_id TEXT, is_income INTEGER, hidden INTEGER, sort_order REAL, tombstone INTEGER)',
      ),
      DB.prepare(
        'CREATE TABLE IF NOT EXISTS budget_category_groups (id TEXT PRIMARY KEY, name TEXT, is_income INTEGER, hidden INTEGER, sort_order REAL, tombstone INTEGER)',
      ),
      DB.prepare(
        'CREATE TABLE IF NOT EXISTS budget_payees (id TEXT PRIMARY KEY, name TEXT, transfer_acct TEXT, tombstone INTEGER)',
      ),
      DB.prepare(
        'CREATE TABLE IF NOT EXISTS budget_records (table_name TEXT NOT NULL, record_key TEXT NOT NULL, row_json TEXT NOT NULL, PRIMARY KEY (table_name, record_key))',
      ),
      DB.prepare(`CREATE TABLE IF NOT EXISTS budget_transactions (
        id TEXT PRIMARY KEY, account_id TEXT, category_id TEXT, payee_id TEXT, amount INTEGER,
        date INTEGER, is_parent INTEGER DEFAULT 0, is_child INTEGER DEFAULT 0, parent_id TEXT,
        tombstone INTEGER DEFAULT 0, pending INTEGER DEFAULT 0, cleared INTEGER DEFAULT 0,
        reconciled INTEGER DEFAULT 0, notes TEXT, imported_description TEXT,
        starting_balance_flag INTEGER DEFAULT 0, transferred_id TEXT, sort_order REAL, schedule TEXT
      )`),
    ]);
  });

  beforeEach(async () => {
    await DB.batch([
      DB.prepare('DELETE FROM budget_transactions'),
      DB.prepare('DELETE FROM budget_accounts'),
      DB.prepare('DELETE FROM budget_categories'),
      DB.prepare('DELETE FROM budget_category_groups'),
      DB.prepare('DELETE FROM budget_records'),
      DB.prepare(
        "INSERT INTO budget_accounts (id, name, offbudget, closed, sort_order, tombstone) VALUES ('checking', 'Checking', 0, 0, 0, 0)",
      ),
      DB.prepare(
        "INSERT INTO budget_transactions (id, account_id, amount, date, is_parent, tombstone, pending) VALUES ('sep-1', 'checking', -500, 20260903, 0, 0, 0)",
      ),
      DB.prepare(
        "INSERT INTO budget_transactions (id, account_id, amount, date, is_parent, tombstone, pending) VALUES ('sep-2', 'checking', -250, 20260919, 0, 0, 0)",
      ),
      DB.prepare(
        "INSERT INTO budget_transactions (id, account_id, amount, date, is_parent, tombstone, pending) VALUES ('oct-1', 'checking', -100, 20261002, 0, 0, 0)",
      ),
      DB.prepare(
        "INSERT INTO budget_transactions (id, account_id, amount, date, is_parent, tombstone, pending) VALUES ('split-parent', 'checking', -700, 20260910, 1, 0, 0)",
      ),
    ]);
  });

  it('resolves imported payee mappings before filtering uncategorized transfers', async () => {
    await DB.batch([
      DB.prepare(
        "INSERT INTO budget_accounts VALUES ('savings', 'Savings', 0, 0, 1, 0)",
      ),
      DB.prepare(
        "INSERT INTO budget_payees VALUES ('archived', 'Old', NULL, 1), ('to-savings', '', 'savings', 0)",
      ),
      DB.prepare(
        `INSERT INTO budget_records VALUES ('payee_mapping', 'archived', '{"targetId":"to-savings"}')`,
      ),
      DB.prepare(
        "UPDATE budget_transactions SET payee_id = 'archived' WHERE id = 'sep-1'",
      ),
      DB.prepare(
        "INSERT INTO budget_transactions (id, account_id, amount, date, transferred_id) VALUES ('linked-leg', 'checking', -100, 20260910, 'linked-other'), ('linked-other', 'savings', 100, 20260910, 'linked-leg')",
      ),
      DB.prepare(
        "INSERT INTO budget_payees VALUES ('to-checking', '', 'checking', 0)",
      ),
    ]);
    const result = await executeAqlQuery(DB, {
      table: 'transactions',
      filterExpressions: [
        {
          category: null,
          'account.offbudget': false,
          $or: [
            { 'payee.transfer_acct': null },
            { 'payee.transfer_acct.offbudget': true },
          ],
        },
      ],
      selectExpressions: ['id'],
    });
    expect(result.data).toEqual([{ id: 'oct-1' }, { id: 'sep-2' }]);
  });

  it('groups and filters transactions by transformed month', async () => {
    const result = await executeAqlQuery(DB, {
      table: 'transactions',
      tableOptions: {},
      filterExpressions: [
        { date: { $transform: '$month', $gte: '2026-09' } },
        { date: { $transform: '$month', $lte: '2026-10' } },
        { 'account.offbudget': false },
      ],
      groupExpressions: [{ $month: '$date' }],
      selectExpressions: [
        { month: { $month: '$date' } },
        { activity: { $sum: '$amount' } },
      ],
      orderExpressions: [],
      limit: null,
      offset: null,
      calculation: false,
    });
    expect(result.data).toEqual([
      { month: '2026-10', activity: -100 },
      { month: '2026-09', activity: -750 },
    ]);
  });

  it('groups transaction splits into their parents', async () => {
    await DB.prepare(
      "INSERT INTO budget_transactions (id, account_id, amount, date, is_child, parent_id, tombstone, pending) VALUES ('split-child', 'checking', -200, 20260910, 1, 'split-parent', 0, 0)",
    ).run();
    const result = await executeAqlQuery(DB, {
      table: 'transactions',
      tableOptions: { splits: 'grouped' },
      filterExpressions: [],
      selectExpressions: ['*'],
      groupExpressions: [],
      orderExpressions: [],
      limit: null,
      offset: null,
      calculation: false,
    });
    const transactions = result.data as Array<Record<string, unknown>>;
    expect(
      transactions.find(transaction => transaction.id === 'split-parent'),
    ).toMatchObject({
      amount: -700,
      subtransactions: [{ id: 'split-child', amount: -200 }],
    });
  });

  it('keeps unmatched split lines when grouped filters match a child', async () => {
    await DB.prepare(
      "INSERT INTO budget_transactions (id, account_id, amount, date, is_child, parent_id, notes, tombstone, pending) VALUES ('split-child', 'checking', -200, 20260910, 1, 'split-parent', 'target', 0, 0)",
    ).run();
    const result = await executeAqlQuery(DB, {
      table: 'transactions',
      tableOptions: { splits: 'grouped' },
      filterExpressions: [{ notes: 'target' }],
      selectExpressions: ['*'],
      groupExpressions: [],
      orderExpressions: [],
      limit: null,
      offset: null,
      calculation: false,
    });
    const transactions = result.data as Array<Record<string, unknown>>;
    expect(transactions).toContainEqual(
      expect.objectContaining({
        id: 'split-parent',
        _unmatched: true,
        subtransactions: [
          expect.objectContaining({ id: 'split-child', notes: 'target' }),
        ],
      }),
    );
  });

  it('runs AQL against non-transaction tables with joined fields', async () => {
    await DB.batch([
      DB.prepare(
        "INSERT INTO budget_accounts (id, name, offbudget, closed, sort_order, tombstone) VALUES ('savings', 'Savings', 1, 0, 1, 0)",
      ),
    ]);
    const result = await executeAqlQuery(DB, {
      table: 'accounts',
      tableOptions: {},
      filterExpressions: [
        { $or: [{ offbudget: true }, { name: { $like: '%CHECKING%' } }] },
      ],
      selectExpressions: ['id', 'name', 'offbudget'],
      groupExpressions: [],
      orderExpressions: [],
      limit: 1,
      offset: 0,
      calculation: false,
      rawMode: false,
      withDead: false,
      validateRefs: true,
    });
    expect(result.data).toEqual([
      { id: 'checking', name: 'Checking', offbudget: false },
    ]);
  });

  it('joins and validates related AQL table references', async () => {
    await DB.batch([
      DB.prepare(
        "INSERT INTO budget_category_groups (id, name, is_income, hidden, sort_order, tombstone) VALUES ('expenses', 'Expenses', 0, 0, 0, 0)",
      ),
      DB.prepare(
        "INSERT INTO budget_categories (id, name, category_group_id, is_income, hidden, sort_order, tombstone) VALUES ('food', 'Groceries', 'expenses', 0, 0, 0, 0)",
      ),
    ]);
    const result = await executeAqlQuery(DB, {
      table: 'categories',
      tableOptions: {},
      filterExpressions: [{ 'group.name': 'Expenses' }],
      selectExpressions: [
        { categoryName: 'name' },
        { groupName: 'group.name' },
      ],
      groupExpressions: [],
      orderExpressions: [],
      limit: null,
      offset: null,
      calculation: false,
      rawMode: false,
      withDead: false,
      validateRefs: true,
    });
    expect(result.data).toEqual([
      { categoryName: 'Groceries', groupName: 'Expenses', id: 'food' },
    ]);
    expect(result.dependencies).toEqual(['categories', 'category_groups']);
  });

  it('binds named parameters and safely expands one-of filters', async () => {
    await DB.prepare(
      "INSERT INTO budget_accounts (id, name, offbudget, closed, sort_order, tombstone) VALUES ('quoted''id', 'Quoted', 0, 0, 2, 0)",
    ).run();
    const result = await executeAqlQuery(DB, {
      table: 'accounts',
      tableOptions: {},
      filterExpressions: [
        { $and: [{ id: { $oneof: ["quoted'id"] } }, { name: ':accountName' }] },
      ],
      params: { accountName: 'Quoted' },
      selectExpressions: ['id', 'name'],
      groupExpressions: [],
      orderExpressions: [],
      limit: null,
      offset: null,
      calculation: false,
    });
    expect(result.data).toEqual([{ id: "quoted'id", name: 'Quoted' }]);
  });

  it('queries JSON-backed AQL tables and applies their schema', async () => {
    await DB.batch([
      DB.prepare(
        'INSERT INTO budget_records (table_name, record_key, row_json) VALUES (\'account_groups\', \'group-b\', \'{"id":"group-b","name":"B group","sort_order":2,"tombstone":false}\')',
      ),
      DB.prepare(
        'INSERT INTO budget_records (table_name, record_key, row_json) VALUES (\'account_groups\', \'group-a\', \'{"id":"group-a","name":"A group","sort_order":1,"tombstone":false}\')',
      ),
    ]);
    const result = await executeAqlQuery(DB, {
      table: 'account_groups',
      tableOptions: {},
      filterExpressions: [{ name: { $regexp: '^A.*$' } }],
      selectExpressions: ['*'],
      groupExpressions: [],
      orderExpressions: [],
      limit: null,
      offset: null,
      calculation: false,
      rawMode: false,
      withDead: false,
      validateRefs: true,
    });
    expect(result.data).toEqual([
      { id: 'group-a', name: 'A group', sort_order: 1, tombstone: false },
    ]);
    expect(result.dependencies).toEqual(['account_groups']);
  });

  it('calculates totals with ordinary AQL filters', async () => {
    const result = await executeAqlQuery(DB, {
      table: 'transactions',
      tableOptions: {},
      filterExpressions: [
        { amount: { $lt: 0 } },
        { date: [{ $gte: '2026-09-01' }, { $lte: '2026-09-30' }] },
      ],
      selectExpressions: [{ result: { $sum: '$amount' } }],
      groupExpressions: [],
      orderExpressions: [],
      limit: null,
      offset: null,
      calculation: true,
    });
    expect(result.data).toBe(-750);
  });
});
