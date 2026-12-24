// oxlint-disable-next-line actual/no-extraneous-dependencies
import { applyD1Migrations, env } from 'cloudflare:test';
import { Either, Schema } from 'effect';
import { beforeAll, describe, expect, it } from 'vitest';

import { TransactionReadSpec } from '../src/budget/transaction-read-spec';
import type { TransactionPredicate } from '../src/budget/transaction-read-spec';
import {
  readForecastTransactions,
  readRegister,
  readTransactions,
} from '../src/budget/transaction-reads';

const { DB, BUDGET_TEST_MIGRATIONS } = env as typeof env & {
  DB: D1Database;
  BUDGET_TEST_MIGRATIONS: Parameters<typeof applyD1Migrations>[1];
};
const comparison = (
  field: Extract<TransactionPredicate, { kind: 'comparison' }>['field'],
  op: Extract<TransactionPredicate, { kind: 'comparison' }>['op'],
  value: Extract<TransactionPredicate, { kind: 'comparison' }>['value'],
): TransactionPredicate => ({ kind: 'comparison', field, op, value });
const register = {
  operation: 'register',
  visibility: 'live',
  splits: 'families',
  fields: null,
  order: [],
  limit: null,
  offset: 0,
  where: { kind: 'all', items: [] },
} as const satisfies TransactionReadSpec;

describe('typed D1 transaction reads', () => {
  beforeAll(async () => {
    await applyD1Migrations(DB, BUDGET_TEST_MIGRATIONS);
    await DB.batch([
      DB.prepare(
        "INSERT INTO budget_accounts (id, name) VALUES ('checking', 'Checking'), ('savings', 'Savings')",
      ),
      DB.prepare(
        "INSERT INTO budget_payees (id, name, transfer_acct) VALUES ('transfer', '', 'savings'), ('old', 'Old', NULL)",
      ),
      DB.prepare(
        `INSERT INTO budget_records VALUES ('payee_mapping', 'old', '{"targetId":"transfer"}')`,
      ),
      DB.prepare(`INSERT INTO budget_transactions (id, account_id, payee_id, date, amount, notes, is_parent, is_child, parent_id, pending, tombstone) VALUES
        ('a', 'checking', NULL, 20260903, 500, 'Hardware', 0, 0, NULL, 0, 0),
        ('parent', 'checking', NULL, 20260910, -700, NULL, 1, 0, NULL, 0, 0),
        ('child-1', 'checking', NULL, 20260910, -200, 'Groceries #food', 0, 1, 'parent', 0, 0),
        ('child-2', 'checking', NULL, 20260910, -500, 'Hardware', 0, 1, 'parent', 0, 0),
        ('b', 'checking', 'old', 20261002, -100, NULL, 0, 0, NULL, 0, 0),
        ('dead', 'checking', NULL, 20261005, -900, NULL, 0, 0, NULL, 0, 1),
        ('pending', 'checking', NULL, 20261005, -900, NULL, 0, 0, NULL, 1, 0)`),
    ]);
  });

  it('paginates matched families and keeps unmatched siblings', async () => {
    expect(
      await readTransactions(DB, {
        ...register,
        fields: ['id'],
        limit: 1,
        where: comparison('notes', 'like', '%Groceries%'),
      }),
    ).toEqual([
      {
        id: 'parent',
        _unmatched: true,
        subtransactions: [
          { id: 'child-1' },
          { id: 'child-2', _unmatched: true },
        ],
      },
    ]);
  });

  it('totals only split leaves and visible entries', async () => {
    expect(
      await readTransactions(DB, {
        operation: 'totals',
        visibility: 'live',
        splits: 'leaves',
        dimensions: ['month'],
        fields: [],
        limit: null,
        offset: 0,
        where: {
          kind: 'all',
          items: [
            comparison('month', 'gte', '2026-09-01'),
            comparison('amount', 'lt', 0),
          ],
        },
      }),
    ).toEqual([
      { month: '2026-09', total: -700, count: 2 },
      { month: '2026-10', total: -100, count: 1 },
    ]);
  });

  it('computes sum, average, min, max, and count aggregates', async () => {
    expect(
      await readTransactions(DB, {
        ...register,
        operation: 'totals',
        splits: 'leaves',
        dimensions: [],
        fields: [],
        aggregates: [
          { op: 'sum', field: 'amount' },
          { op: 'avg', field: 'amount' },
          { op: 'min', field: 'amount' },
          { op: 'max', field: 'amount' },
          { op: 'count', field: '*' },
        ],
        where: {
          kind: 'all',
          items: [
            comparison('month', 'gte', '2026-10-01'),
            comparison('month', 'lt', '2026-11-01'),
          ],
        },
      }),
    ).toEqual([
      {
        __agg0: -100,
        __agg1: -100,
        __agg2: -100,
        __agg3: -100,
        __agg4: 1,
      },
    ]);
  });

  it('resolves transfer payee mappings and combines regex and SQL filters', async () => {
    expect(
      await readTransactions(DB, {
        ...register,
        splits: 'individual',
        fields: ['id', 'payee.name'],
        where: {
          kind: 'any',
          items: [
            comparison('payee.transfer_acct', 'eq', 'savings'),
            comparison('notes', 'regex', '#food$'),
          ],
        },
      }),
    ).toEqual([
      { id: 'b', 'payee.name': 'Savings' },
      { id: 'child-1', 'payee.name': null },
    ]);
  });

  it('validates fields and treats quoted filter values as data', async () => {
    const decode = Schema.decodeUnknownEither(TransactionReadSpec, {
      onExcessProperty: 'error',
    });
    expect(Either.isLeft(decode({ ...register, fields: ['unknown'] }))).toBe(
      true,
    );
    expect(Either.isLeft(decode({ query: { table: 'transactions' } }))).toBe(
      true,
    );
    expect(
      await readTransactions(DB, {
        ...register,
        where: comparison('account', 'in', ["checking' OR 1=1"]),
      }),
    ).toEqual([]);
  });

  it('reads legacy register rows and totals through the transaction module', async () => {
    const base = {
      kind: 'rows' as const,
      account: 'checking',
      id: null,
      offbudget: null,
      closed: null,
      cleared: null,
      reconciled: null,
      search: '',
      limit: 10,
      offset: 0,
      uncategorized: false,
    };
    expect(await readRegister(DB, base)).toHaveLength(5);
    expect(await readRegister(DB, { ...base, kind: 'count' })).toBe(3);
    expect(await readRegister(DB, { ...base, kind: 'sum' })).toBe(-300);
  });

  it('reads forecast transactions through the transaction module', async () => {
    const rows = await readForecastTransactions(DB, ['checking']);
    expect(rows.map(row => row.id)).toEqual(['a', 'parent', 'b']);
  });
});
