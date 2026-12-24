// oxlint-disable-next-line actual/no-extraneous-dependencies
import { applyD1Migrations, env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';

import {
  listAccounts,
  readAccountProperties,
} from '../src/budget/account-queries';
import { runD1Query } from '../src/effect-d1';

const { DB, BUDGET_TEST_MIGRATIONS } = env as typeof env & {
  DB: D1Database;
  BUDGET_TEST_MIGRATIONS: Parameters<typeof applyD1Migrations>[1];
};

const read: Parameters<typeof listAccounts>[0] = (statement, parameters) =>
  runD1Query(DB, statement, parameters);

describe('hosted account queries', () => {
  beforeAll(async () => {
    await applyD1Migrations(DB, BUDGET_TEST_MIGRATIONS);
    await DB.batch([
      DB.prepare(`INSERT INTO budget_accounts (id, name, offbudget, closed, sort_order, tombstone, last_reconciled) VALUES
  ('checking', 'Checking', 0, 0, 2, 0, '2027-01-01'),
  ('savings', 'Savings', 0, 0, 1, 0, NULL),
  ('investment', 'Investment', 1, 0, 0, 0, NULL),
  ('closed', 'Closed', 0, 1, 0, 0, NULL),
  ('deleted', 'Deleted', 0, 0, 0, 1, NULL)`),
      DB.prepare(`INSERT INTO budget_transactions (id, account_id, amount, date, is_parent, is_child, parent_id, pending, tombstone) VALUES
  ('opening', 'checking', 5000, 20270101, 0, 0, NULL, 0, 0),
  ('split', 'checking', -300, 20270102, 1, 0, NULL, 0, 0),
  ('child', 'checking', -300, 20270102, 0, 1, 'split', 0, 0),
  ('pending', 'checking', -100, 20270102, 0, 0, NULL, 1, 0),
  ('dead', 'checking', -200, 20270102, 0, 0, NULL, 0, 1),
  ('undated', 'checking', -100, NULL, 0, 0, NULL, 0, 0),
  ('other-account', 'investment', 1000, 20270103, 0, 0, NULL, 0, 0),
  ('dead-account', 'deleted', 1000, 20270103, 0, 0, NULL, 0, 0)`),
    ]);
  });

  it('lists live accounts in register order', async () => {
    const accounts = await listAccounts(read);
    expect(accounts.map(account => account.id)).toEqual([
      'savings',
      'checking',
      'investment',
      'closed',
    ]);
    expect(accounts[1]?.last_reconciled).toBe('2027-01-01');
  });

  it('counts a split once and excludes pending, deleted, and undated entries', async () => {
    expect(await readAccountProperties(read, 'checking')).toEqual({
      balance: 4700,
      numTransactions: 2,
    });
  });

  it.each(['savings', 'deleted', 'missing', "checking' OR '1' = '1"])(
    'returns zero for an account with no matching live entries (%s)',
    async id => {
      expect(await readAccountProperties(read, id)).toEqual({
        balance: 0,
        numTransactions: 0,
      });
    },
  );
});
