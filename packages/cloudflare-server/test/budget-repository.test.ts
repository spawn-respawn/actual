// Miniflare provides this virtual module to Worker test files.
// oxlint-disable-next-line actual/no-extraneous-dependencies
import { env, SELF } from 'cloudflare:test';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { D1BudgetRepository } from '../src/budget-repository';
import type { Env as WorkerEnv } from '../src/index';

const workerEnv = env as unknown as WorkerEnv;
const token = 'development-token';

describe('D1BudgetRepository', () => {
  let repository: D1BudgetRepository;

  beforeAll(async () => {
    await workerEnv.DB.prepare(
      `CREATE TABLE IF NOT EXISTS budget_accounts (
         id TEXT PRIMARY KEY, name TEXT NOT NULL, account_id TEXT,
         balance_current INTEGER, balance_available INTEGER,
         balance_limit INTEGER, mask TEXT, official_name TEXT, type TEXT,
         subtype TEXT, bank TEXT, sort_order REAL,
         offbudget INTEGER NOT NULL DEFAULT 0,
          closed INTEGER NOT NULL DEFAULT 0, tombstone INTEGER NOT NULL DEFAULT 0,
          account_sync_source TEXT, last_reconciled TEXT, last_sync TEXT,
          bank_sync_status TEXT, account_group_id TEXT
       )`,
    ).run();
    await workerEnv.DB.prepare(
      `CREATE TABLE IF NOT EXISTS budget_categories (
         id TEXT PRIMARY KEY, name TEXT NOT NULL, is_income INTEGER NOT NULL DEFAULT 0,
          category_group_id TEXT, sort_order REAL, tombstone INTEGER NOT NULL DEFAULT 0,
          hidden INTEGER NOT NULL DEFAULT 0, goal_def TEXT, cleanup_def TEXT,
          template_settings TEXT
       )`,
    ).run();
    await workerEnv.DB.prepare(
      `CREATE TABLE IF NOT EXISTS budget_category_groups (
         id TEXT PRIMARY KEY, name TEXT NOT NULL, is_income INTEGER NOT NULL DEFAULT 0,
          sort_order REAL, tombstone INTEGER NOT NULL DEFAULT 0,
          hidden INTEGER NOT NULL DEFAULT 0
       )`,
    ).run();
    await workerEnv.DB.prepare(
      `CREATE TABLE IF NOT EXISTS budget_transactions (
         id TEXT PRIMARY KEY,
         account_id TEXT,
         payee_id TEXT,
         category_id TEXT,
         amount INTEGER NOT NULL,
         description TEXT,
         notes TEXT,
         date INTEGER,
         financial_id TEXT,
         type TEXT,
         location TEXT,
         error TEXT,
         imported_description TEXT,
         starting_balance_flag INTEGER NOT NULL DEFAULT 0,
         transferred_id TEXT,
         sort_order REAL,
         is_parent INTEGER NOT NULL DEFAULT 0,
         is_child INTEGER NOT NULL DEFAULT 0,
          tombstone INTEGER NOT NULL DEFAULT 0, parent_id TEXT,
          cleared INTEGER NOT NULL DEFAULT 1, pending INTEGER NOT NULL DEFAULT 0,
          reconciled INTEGER NOT NULL DEFAULT 0, schedule TEXT, raw_synced_data TEXT
       )`,
    ).run();
    await workerEnv.DB.prepare(
      `CREATE TABLE IF NOT EXISTS budget_payees (
         id TEXT PRIMARY KEY, name TEXT NOT NULL, transfer_acct TEXT,
         favorite INTEGER NOT NULL DEFAULT 0, learn_categories INTEGER NOT NULL DEFAULT 0,
          tombstone INTEGER NOT NULL DEFAULT 0, category TEXT
       )`,
    ).run();
    await workerEnv.DB.prepare(
      `CREATE TABLE IF NOT EXISTS budget_records (
        table_name TEXT NOT NULL, record_key TEXT NOT NULL, row_json TEXT NOT NULL,
        PRIMARY KEY (table_name, record_key)
      )`,
    ).run();
    await workerEnv.DB.batch([
      workerEnv.DB.prepare(
        `CREATE TABLE IF NOT EXISTS budget_import_accounts AS
         SELECT '' AS import_id, * FROM budget_accounts WHERE 0`,
      ),
      workerEnv.DB.prepare(
        `CREATE TABLE IF NOT EXISTS budget_import_category_groups AS
         SELECT '' AS import_id, * FROM budget_category_groups WHERE 0`,
      ),
      workerEnv.DB.prepare(
        `CREATE TABLE IF NOT EXISTS budget_import_categories AS
         SELECT '' AS import_id, * FROM budget_categories WHERE 0`,
      ),
      workerEnv.DB.prepare(
        `CREATE TABLE IF NOT EXISTS budget_import_transactions AS
         SELECT '' AS import_id, * FROM budget_transactions WHERE 0`,
      ),
      workerEnv.DB.prepare(
        `CREATE TABLE IF NOT EXISTS budget_import_payees AS
         SELECT '' AS import_id, * FROM budget_payees WHERE 0`,
      ),
      workerEnv.DB.prepare(
        `CREATE TABLE IF NOT EXISTS budget_import_records (
          import_id TEXT NOT NULL, table_name TEXT NOT NULL,
          record_key TEXT NOT NULL, row_json TEXT NOT NULL,
          PRIMARY KEY (import_id, table_name, record_key)
        )`,
      ),
    ]);
    await workerEnv.DB.prepare(
      `CREATE TABLE IF NOT EXISTS import_runs (
         id TEXT PRIMARY KEY, source_fingerprint TEXT NOT NULL,
         status TEXT NOT NULL, completed_at TEXT
       )`,
    ).run();
  });

  beforeEach(async () => {
    await workerEnv.DB.batch([
      workerEnv.DB.prepare('DELETE FROM budget_transactions'),
      workerEnv.DB.prepare('DELETE FROM budget_payees'),
      workerEnv.DB.prepare('DELETE FROM budget_categories'),
      workerEnv.DB.prepare('DELETE FROM budget_category_groups'),
      workerEnv.DB.prepare('DELETE FROM budget_accounts'),
      workerEnv.DB.prepare('DELETE FROM budget_records'),
    ]);
    repository = new D1BudgetRepository(workerEnv.DB);
  });

  it('lists transactions from D1', async () => {
    await workerEnv.DB.prepare(
      `INSERT INTO budget_transactions
       (id, amount, description, date) VALUES (?, ?, ?, ?)`,
    )
      .bind('transaction-1', -500, 'Coffee', 20260903)
      .run();

    await expect(repository.listTransactions()).resolves.toEqual([
      {
        id: 'transaction-1',
        accountId: null,
        payeeId: null,
        categoryId: null,
        amount: -500,
        description: 'Coffee',
        notes: null,
        date: 20260903,
        tombstone: false,
      },
    ]);
  });

  it('returns a complete budget snapshot through the Worker route', async () => {
    await workerEnv.DB.batch([
      workerEnv.DB.prepare(
        `INSERT INTO budget_accounts (id, name, offbudget, closed, tombstone)
         VALUES (?, ?, 0, 0, 0)`,
      ).bind('account-1', 'Checking'),
      workerEnv.DB.prepare(
        `INSERT INTO budget_category_groups (id, name, is_income, tombstone)
         VALUES (?, ?, 0, 0)`,
      ).bind('group-1', 'Bills'),
      workerEnv.DB.prepare(
        `INSERT INTO budget_categories
         (id, name, category_group_id, is_income, tombstone)
         VALUES (?, ?, ?, 0, 0)`,
      ).bind('category-1', 'Coffee', 'group-1'),
      workerEnv.DB.prepare(
        `INSERT INTO budget_transactions
         (id, account_id, category_id, amount, date, tombstone)
         VALUES (?, ?, ?, ?, ?, 0)`,
      ).bind('transaction-1', 'account-1', 'category-1', -500, 20260903),
      workerEnv.DB.prepare(
        `INSERT INTO budget_payees (id, name) VALUES (?, ?)`,
      ).bind('payee-1', 'Coffee Shop'),
    ]);

    const response = await SELF.fetch('https://example.com/budget/snapshot', {
      headers: { 'X-ACTUAL-TOKEN': token },
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual(
      expect.objectContaining({
        accounts: [expect.objectContaining({ id: 'account-1' })],
        categoryGroups: [expect.objectContaining({ id: 'group-1' })],
        categories: [expect.objectContaining({ id: 'category-1' })],
        payees: [expect.objectContaining({ id: 'payee-1' })],
        transactions: [expect.objectContaining({ id: 'transaction-1' })],
      }),
    );
  });

  it('updates a transaction through the Worker route', async () => {
    await workerEnv.DB.prepare(
      `INSERT INTO budget_transactions
       (id, amount, description, date) VALUES (?, ?, ?, ?)`,
    )
      .bind('transaction-1', -500, 'Coffee', 20260903)
      .run();

    const response = await SELF.fetch(
      'https://example.com/budget/transactions/transaction-1',
      {
        method: 'PATCH',
        headers: {
          'X-ACTUAL-TOKEN': token,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ notes: 'Updated by Worker', amount: -600 }),
      },
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      transaction: {
        id: 'transaction-1',
        accountId: null,
        payeeId: null,
        categoryId: null,
        amount: -600,
        description: 'Coffee',
        notes: 'Updated by Worker',
        date: 20260903,
        tombstone: false,
      },
    });
  });

  it('applies transaction batches without clearing imported fields', async () => {
    await workerEnv.DB.prepare(
      `INSERT INTO budget_transactions
       (id, amount, description, date) VALUES (?, ?, ?, ?)`,
    )
      .bind('transaction-1', -500, 'Imported description', 20260903)
      .run();

    const response = await SELF.fetch(
      'https://example.com/budget/transactions/batch',
      {
        method: 'POST',
        headers: {
          'X-ACTUAL-TOKEN': token,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          updated: [{ id: 'transaction-1', amount: -600, notes: 'Updated' }],
        }),
      },
    );

    expect(response.status).toBe(200);
    await expect(repository.listTransactions()).resolves.toEqual([
      expect.objectContaining({
        id: 'transaction-1',
        amount: -600,
        description: 'Imported description',
        notes: 'Updated',
      }),
    ]);
  });

  it('applies account, category, and payee entity changes', async () => {
    await workerEnv.DB.batch([
      workerEnv.DB.prepare(
        `INSERT INTO budget_accounts (id, name, sort_order)
         VALUES (?, ?, ?)`,
      ).bind('account-1', 'Checking', 1),
      workerEnv.DB.prepare(
        `INSERT INTO budget_category_groups (id, name, sort_order)
         VALUES (?, ?, ?)`,
      ).bind('group-1', 'Bills', 1),
      workerEnv.DB.prepare(
        `INSERT INTO budget_categories (id, name, category_group_id, sort_order)
         VALUES (?, ?, ?, ?)`,
      ).bind('category-1', 'Coffee', 'group-1', 1),
      workerEnv.DB.prepare(
        `INSERT INTO budget_payees (id, name) VALUES (?, ?)`,
      ).bind('payee-1', 'Coffee Shop'),
    ]);

    const response = await SELF.fetch(
      'https://example.com/budget/entities/batch',
      {
        method: 'POST',
        headers: {
          'X-ACTUAL-TOKEN': token,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          accounts: { updated: [{ id: 'account-1', name: 'Main Checking' }] },
          categoryGroups: {
            updated: [{ id: 'group-1', name: 'Monthly Bills' }],
          },
          categories: { updated: [{ id: 'category-1', name: 'Coffee Shops' }] },
          payees: { updated: [{ id: 'payee-1', name: 'Coffee Company' }] },
        }),
      },
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ applied: 4 });
    await expect(
      workerEnv.DB.prepare('SELECT name FROM budget_accounts WHERE id = ?')
        .bind('account-1')
        .first(),
    ).resolves.toEqual({ name: 'Main Checking' });
    await expect(
      workerEnv.DB.prepare('SELECT name FROM budget_payees WHERE id = ?')
        .bind('payee-1')
        .first(),
    ).resolves.toEqual({ name: 'Coffee Company' });
  });

  it('imports normalized rows through the Worker route', async () => {
    const response = await SELF.fetch('https://example.com/budget/import', {
      method: 'POST',
      headers: {
        'X-ACTUAL-TOKEN': token,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        importId: 'test-import',
        table: 'transactions',
        replace: true,
        rows: [
          {
            id: 'transaction-1',
            accountId: null,
            payeeId: null,
            categoryId: null,
            amount: -500,
            description: 'Coffee',
            notes: null,
            date: 20260903,
            tombstone: false,
            financialId: null,
            type: null,
            location: null,
            error: null,
            importedDescription: null,
            startingBalanceFlag: false,
            transferredId: null,
            sortOrder: null,
            isParent: false,
            isChild: false,
          },
        ],
      }),
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ imported: 1 });
    const commitResponse = await SELF.fetch(
      'https://example.com/budget/import/commit',
      {
        method: 'POST',
        headers: {
          'X-ACTUAL-TOKEN': token,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ importId: 'test-import' }),
      },
    );
    expect(commitResponse.status).toBe(200);
    await expect(commitResponse.json()).resolves.toEqual({
      committed: true,
      counts: {
        accounts: 0,
        categoryGroups: 0,
        categories: 0,
        payees: 0,
        transactions: 1,
      },
    });
    await expect(repository.listTransactions()).resolves.toEqual([
      expect.objectContaining({ id: 'transaction-1', amount: -500 }),
    ]);
  });

  it('rejects import batches larger than the D1 batch limit', async () => {
    const response = await SELF.fetch('https://example.com/budget/import', {
      method: 'POST',
      headers: {
        'X-ACTUAL-TOKEN': token,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        importId: 'oversized-import',
        table: 'transactions',
        rows: Array.from({ length: 91 }, (_, index) => ({ id: `${index}` })),
      }),
    });

    expect(response.status).toBe(400);
  });

  it('preserves additional budget tables in snapshots', async () => {
    await repository.importRows(
      'data-import',
      'zero_budgets',
      [
        {
          id: '2026-09-category-1',
          month: 202609,
          category: 'category-1',
          amount: 500,
          carryover: 1,
        },
      ],
      true,
    );

    await expect(repository.commitImport('data-import')).resolves.toEqual({
      accounts: 0,
      categoryGroups: 0,
      categories: 0,
      payees: 0,
      transactions: 0,
      tables: { zero_budgets: 1 },
    });
    await expect(repository.getSnapshot()).resolves.toEqual(
      expect.objectContaining({
        tables: expect.objectContaining({
          zero_budgets: [
            {
              id: '2026-09-category-1',
              month: 202609,
              category: 'category-1',
              amount: 500,
              carryover: 1,
            },
          ],
        }),
      }),
    );
  });

  it('commits accounts, categories, and transactions together', async () => {
    await repository.importRows(
      'complete-import',
      'accounts',
      [
        {
          id: 'account-1',
          name: 'Checking',
          accountId: null,
          balanceCurrent: 1000,
          balanceAvailable: null,
          balanceLimit: null,
          mask: null,
          officialName: null,
          type: 'checking',
          subtype: null,
          bank: null,
          sortOrder: null,
          offbudget: false,
          closed: false,
          tombstone: false,
        },
      ],
      true,
    );
    await repository.importRows(
      'complete-import',
      'category-groups',
      [
        {
          id: 'group-1',
          name: 'Bills',
          isIncome: false,
          sortOrder: 0,
          tombstone: false,
        },
      ],
      false,
    );
    await repository.importRows(
      'complete-import',
      'categories',
      [
        {
          id: 'category-1',
          name: 'Utilities',
          isIncome: false,
          categoryGroupId: 'group-1',
          sortOrder: 0,
          tombstone: false,
        },
      ],
      false,
    );
    await repository.importRows(
      'complete-import',
      'payees',
      [
        {
          id: 'payee-1',
          name: 'Power Company',
          transferAccountId: null,
          favorite: false,
          learnCategories: true,
          tombstone: false,
        },
      ],
      false,
    );
    await repository.importRows(
      'complete-import',
      'transactions',
      [
        {
          id: 'transaction-1',
          accountId: 'account-1',
          payeeId: 'payee-1',
          categoryId: 'category-1',
          amount: -100,
          description: 'Power',
          notes: null,
          date: 20260903,
          tombstone: false,
          financialId: null,
          type: null,
          location: null,
          error: null,
          importedDescription: null,
          startingBalanceFlag: false,
          transferredId: null,
          sortOrder: null,
          isParent: false,
          isChild: false,
        },
      ],
      false,
    );

    await repository.commitImport('complete-import');
    await expect(
      workerEnv.DB.prepare(
        'SELECT COUNT(*) AS count FROM budget_accounts',
      ).first(),
    ).resolves.toEqual({ count: 1 });
    await expect(
      workerEnv.DB.prepare(
        'SELECT COUNT(*) AS count FROM budget_categories',
      ).first(),
    ).resolves.toEqual({ count: 1 });
    await expect(
      workerEnv.DB.prepare(
        'SELECT COUNT(*) AS count FROM budget_payees',
      ).first(),
    ).resolves.toEqual({ count: 1 });
    await expect(repository.listTransactions()).resolves.toEqual([
      expect.objectContaining({
        id: 'transaction-1',
        accountId: 'account-1',
        categoryId: 'category-1',
      }),
    ]);
  });
});
