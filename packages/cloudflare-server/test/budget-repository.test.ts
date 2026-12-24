// Miniflare provides this virtual module to Worker test files.
// oxlint-disable-next-line actual/no-extraneous-dependencies
import { env, SELF } from 'cloudflare:test';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { D1BudgetRepository } from '../src/budget/budget-repository';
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
         status TEXT NOT NULL, completed_at TEXT,
         source_content_hash TEXT, destination_content_hash TEXT
       )`,
    ).run();
    await workerEnv.DB.prepare(
      `CREATE TABLE IF NOT EXISTS budget_files (
         id TEXT PRIMARY KEY, name TEXT, snapshot_revision INTEGER NOT NULL DEFAULT 0,
         snapshot_key TEXT, snapshot_checksum TEXT, deleted_at TEXT,
         updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      )`,
    ).run();
    await workerEnv.DB.prepare(
      `CREATE TABLE IF NOT EXISTS budget_revisions (
         id TEXT PRIMARY KEY, revision INTEGER NOT NULL DEFAULT 0
       )`,
    ).run();
    await workerEnv.DB.prepare(
      `CREATE TABLE IF NOT EXISTS auth_rate_limits (
         key TEXT PRIMARY KEY, window_start INTEGER NOT NULL,
         attempts INTEGER NOT NULL CHECK (attempts >= 0)
       )`,
    ).run();
    await workerEnv.DB.prepare(
      `CREATE TABLE IF NOT EXISTS budget_snapshots (
         id TEXT PRIMARY KEY, file_id TEXT NOT NULL DEFAULT 'hosted-budget',
         key TEXT NOT NULL UNIQUE, checksum TEXT NOT NULL,
         revision INTEGER NOT NULL,
         created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
       )`,
    ).run();

    await workerEnv.DB.prepare(
      `INSERT OR IGNORE INTO budget_revisions (id, revision)
       VALUES ('hosted-budget', 0)`,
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
      workerEnv.DB.prepare('DELETE FROM budget_snapshots'),
      workerEnv.DB.prepare('DELETE FROM auth_rate_limits'),
      workerEnv.DB.prepare(
        "UPDATE budget_revisions SET revision = 0 WHERE id = 'hosted-budget'",
      ),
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

  it.each([
    ['/budget/import/commit', [], 'Import request must be an object'],
    ['/budget/import/commit', { importId: '' }, 'Import id is required'],
    [
      '/budget/snapshot/restore',
      { key: 'some-other-prefix/file.json' },
      'Import snapshot key is invalid',
    ],
  ])('rejects an invalid %s request', async (path, body, error) => {
    const response = await SELF.fetch(`https://example.com${path}`, {
      method: 'POST',
      headers: {
        'X-ACTUAL-TOKEN': token,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({ error });
  });

  it('exports and restores immutable R2 snapshots', async () => {
    await workerEnv.DB.prepare(
      `INSERT INTO budget_accounts (id, name, offbudget, closed, tombstone)
       VALUES (?, ?, 0, 0, 0)`,
    )
      .bind('account-1', 'Checking')
      .run();

    const exportResponse = await SELF.fetch(
      'https://example.com/budget/snapshot/export',
      {
        method: 'POST',
        headers: { 'X-ACTUAL-TOKEN': token },
      },
    );
    expect(exportResponse.status).toBe(200);
    const exported = (await exportResponse.json()) as {
      key: string;
      checksum: string;
      revision: number;
    };
    expect(exported.key).toMatch(
      /^budgets\/hosted-budget\/snapshots\/\d+-[^/]+\.json$/,
    );
    expect(exported.checksum).toMatch(/^[a-f0-9]{64}$/);
    expect(exported.revision).toBe(1);

    await workerEnv.DB.prepare('DELETE FROM budget_accounts').run();
    const restoreResponse = await SELF.fetch(
      'https://example.com/budget/snapshot/restore',
      {
        method: 'POST',
        headers: {
          'X-ACTUAL-TOKEN': token,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ key: exported.key }),
      },
    );
    expect(restoreResponse.status).toBe(200);
    await expect(restoreResponse.json()).resolves.toEqual(
      expect.objectContaining({ restored: true }),
    );
    await expect(
      workerEnv.DB.prepare('SELECT name FROM budget_accounts WHERE id = ?')
        .bind('account-1')
        .first(),
    ).resolves.toEqual({ name: 'Checking' });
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
      revision: 1,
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
    await expect(response.json()).resolves.toEqual({ applied: 4, revision: 1 });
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
      revision: 1,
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

  it('tombstones deleted transactions and rejects stale revisions', async () => {
    await workerEnv.DB.prepare(
      'INSERT INTO budget_transactions (id, amount) VALUES (?, ?)',
    )
      .bind('transaction-1', -500)
      .run();

    const response = await SELF.fetch(
      'https://example.com/budget/transactions/batch',
      {
        method: 'POST',
        headers: {
          'X-ACTUAL-TOKEN': token,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ deleted: [{ id: 'transaction-1' }] }),
      },
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ applied: 1, revision: 1 });
    await expect(
      workerEnv.DB.prepare(
        'SELECT tombstone FROM budget_transactions WHERE id = ?',
      )
        .bind('transaction-1')
        .first(),
    ).resolves.toEqual({ tombstone: 1 });

    const staleResponse = await SELF.fetch(
      'https://example.com/budget/transactions/batch',
      {
        method: 'POST',
        headers: {
          'X-ACTUAL-TOKEN': token,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          revision: 0,
          updated: [{ id: 'transaction-1', notes: 'stale' }],
        }),
      },
    );

    expect(staleResponse.status).toBe(409);
  });

  it('transfers category references before tombstoning a category', async () => {
    await workerEnv.DB.batch([
      workerEnv.DB.prepare(
        'INSERT INTO budget_category_groups (id, name) VALUES (?, ?)',
      ).bind('group-1', 'Bills'),
      workerEnv.DB.prepare(
        'INSERT INTO budget_categories (id, name, category_group_id) VALUES (?, ?, ?)',
      ).bind('category-1', 'Old', 'group-1'),
      workerEnv.DB.prepare(
        'INSERT INTO budget_categories (id, name, category_group_id) VALUES (?, ?, ?)',
      ).bind('category-2', 'New', 'group-1'),
      workerEnv.DB.prepare(
        'INSERT INTO budget_records (table_name, record_key, row_json) VALUES (?, ?, ?)',
      ).bind(
        'category_mapping',
        'mapping-1',
        JSON.stringify({ transferId: 'category-1' }),
      ),
      workerEnv.DB.prepare(
        'INSERT INTO budget_transactions (id, amount, category_id) VALUES (?, ?, ?)',
      ).bind('transaction-1', -100, 'category-1'),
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
          categories: {
            deleted: [{ id: 'category-1', transferId: 'category-2' }],
          },
        }),
      },
    );

    expect(response.status).toBe(200);
    await expect(
      workerEnv.DB.prepare(
        'SELECT tombstone FROM budget_categories WHERE id = ?',
      )
        .bind('category-1')
        .first(),
    ).resolves.toEqual({ tombstone: 1 });
    await expect(
      workerEnv.DB.prepare(
        'SELECT category_id FROM budget_transactions WHERE id = ?',
      )
        .bind('transaction-1')
        .first(),
    ).resolves.toEqual({ category_id: 'category-2' });
    await expect(
      workerEnv.DB.prepare(
        'SELECT row_json FROM budget_records WHERE table_name = ? AND record_key = ?',
      )
        .bind('category_mapping', 'mapping-1')
        .first(),
    ).resolves.toEqual({
      row_json: JSON.stringify({ transferId: 'category-2' }),
    });
  });

  it('remaps transactions and mappings when merging payees', async () => {
    await workerEnv.DB.batch([
      workerEnv.DB.prepare(
        'INSERT INTO budget_payees (id, name) VALUES (?, ?)',
      ).bind('payee-target', 'Target'),
      workerEnv.DB.prepare(
        'INSERT INTO budget_payees (id, name) VALUES (?, ?)',
      ).bind('payee-source', 'Source'),
      workerEnv.DB.prepare(
        'INSERT INTO budget_transactions (id, amount, payee_id) VALUES (?, ?, ?)',
      ).bind('transaction-1', -100, 'payee-source'),
      workerEnv.DB.prepare(
        'INSERT INTO budget_records (table_name, record_key, row_json) VALUES (?, ?, ?)',
      ).bind(
        'payee_mapping',
        'mapping-1',
        JSON.stringify({ targetId: 'payee-source' }),
      ),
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
          payeeMerges: [
            { targetId: 'payee-target', mergeIds: ['payee-source'] },
          ],
        }),
      },
    );

    expect(response.status).toBe(200);
    await expect(
      workerEnv.DB.prepare(
        'SELECT payee_id FROM budget_transactions WHERE id = ?',
      )
        .bind('transaction-1')
        .first(),
    ).resolves.toEqual({ payee_id: 'payee-target' });
    await expect(
      workerEnv.DB.prepare('SELECT tombstone FROM budget_payees WHERE id = ?')
        .bind('payee-source')
        .first(),
    ).resolves.toEqual({ tombstone: 1 });
    await expect(
      workerEnv.DB.prepare(
        `SELECT row_json FROM budget_records
         WHERE table_name = 'payee_mapping' AND record_key = 'payee-source'`,
      ).first(),
    ).resolves.toEqual({
      row_json: JSON.stringify({
        id: 'payee-source',
        targetId: 'payee-target',
      }),
    });
    await expect(
      workerEnv.DB.prepare(
        `SELECT row_json FROM budget_records
         WHERE table_name = 'payee_mapping' AND record_key = 'mapping-1'`,
      ).first(),
    ).resolves.toEqual({
      row_json: JSON.stringify({ targetId: 'payee-target' }),
    });
  });

  it('rejects invalid entity fields and transfer payee deletion', async () => {
    await workerEnv.DB.batch([
      workerEnv.DB.prepare(
        "INSERT INTO budget_accounts (id, name) VALUES ('account-1', 'Checking')",
      ),
      workerEnv.DB.prepare(
        `INSERT INTO budget_payees (id, name, transfer_acct)
         VALUES ('payee-transfer', '', 'account-1')`,
      ),
    ]);
    const invalidField = await SELF.fetch(
      'https://example.com/budget/entities/batch',
      {
        method: 'POST',
        headers: {
          'X-ACTUAL-TOKEN': token,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          accounts: { updated: [{ id: 'account-1', unknownField: true }] },
        }),
      },
    );
    expect(invalidField.status).toBe(400);
    const invalidType = await SELF.fetch(
      'https://example.com/budget/entities/batch',
      {
        method: 'POST',
        headers: {
          'X-ACTUAL-TOKEN': token,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          accounts: { updated: [{ id: 'account-1', closed: 'yes' }] },
        }),
      },
    );
    expect(invalidType.status).toBe(400);
    const deleteTransfer = await SELF.fetch(
      'https://example.com/budget/entities/batch',
      {
        method: 'POST',
        headers: {
          'X-ACTUAL-TOKEN': token,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          payees: { deleted: [{ id: 'payee-transfer' }] },
        }),
      },
    );
    expect(deleteTransfer.status).toBe(400);
    await expect(deleteTransfer.json()).resolves.toEqual({
      error: 'Transfer payees cannot be deleted',
    });
  });

  it('rejects merging into a transfer payee', async () => {
    await workerEnv.DB.batch([
      workerEnv.DB.prepare(
        "INSERT INTO budget_accounts (id, name) VALUES ('account-1', 'Checking')",
      ),
      workerEnv.DB.prepare(
        `INSERT INTO budget_payees (id, name, transfer_acct)
         VALUES ('payee-transfer', '', 'account-1'), ('payee-source', 'Source', NULL)`,
      ),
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
          payeeMerges: [
            { targetId: 'payee-transfer', mergeIds: ['payee-source'] },
          ],
        }),
      },
    );
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({
      error: 'Transfer payees cannot be merge targets',
    });
  });

  it('closes an account with a linked balance transfer and unlinks bank metadata', async () => {
    await workerEnv.DB.batch([
      workerEnv.DB.prepare(
        `INSERT INTO budget_accounts
         (id, name, account_id, bank, balance_current, account_sync_source,
          bank_sync_status)
         VALUES (?, ?, 'external', 'bank-1', 1000, 'goCardless', 'linked'),
          (?, ?, NULL, NULL, NULL, NULL, NULL)`,
      ).bind('account-source', 'Source', 'account-target', 'Target'),
      workerEnv.DB.prepare(
        'INSERT INTO budget_payees (id, name, transfer_acct) VALUES (?, ?, ?), (?, ?, ?)',
      ).bind(
        'payee-source-transfer',
        'Source transfer',
        'account-source',
        'payee-target-transfer',
        'Target transfer',
        'account-target',
      ),
      workerEnv.DB.prepare(
        'INSERT INTO budget_transactions (id, account_id, amount) VALUES (?, ?, ?)',
      ).bind('transaction-1', 'account-source', 100),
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
          accountCloses: [
            { id: 'account-source', transferAccountId: 'account-target' },
          ],
        }),
      },
    );

    expect(response.status).toBe(200);
    await expect(
      workerEnv.DB.prepare(
        `SELECT closed, account_id, bank, balance_current,
                account_sync_source, bank_sync_status
         FROM budget_accounts WHERE id = ?`,
      )
        .bind('account-source')
        .first(),
    ).resolves.toEqual({
      closed: 1,
      account_id: null,
      bank: null,
      balance_current: null,
      account_sync_source: null,
      bank_sync_status: null,
    });
    await expect(
      workerEnv.DB.prepare(
        `SELECT COUNT(*) AS count FROM budget_transactions
         WHERE account_id = 'account-target' AND amount = 100 AND transferred_id IS NOT NULL`,
      ).first(),
    ).resolves.toEqual({ count: 1 });
  });

  it('deletes an empty account when closing it', async () => {
    await workerEnv.DB.batch([
      workerEnv.DB.prepare(
        `INSERT INTO budget_accounts
         (id, name, account_id, bank, account_sync_source)
         VALUES ('empty-account', 'Empty', 'external', 'bank-1', 'goCardless')`,
      ),
      workerEnv.DB.prepare(
        "INSERT INTO budget_payees (id, name, transfer_acct) VALUES ('transfer-empty', '', 'empty-account')",
      ),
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
          accountCloses: [{ id: 'empty-account' }],
        }),
      },
    );
    expect(response.status).toBe(200);
    await expect(
      workerEnv.DB.prepare(
        `SELECT closed, tombstone, account_id, bank, account_sync_source
         FROM budget_accounts WHERE id = 'empty-account'`,
      ).first(),
    ).resolves.toEqual({
      closed: 1,
      tombstone: 1,
      account_id: null,
      bank: null,
      account_sync_source: null,
    });
    await expect(
      workerEnv.DB.prepare(
        "SELECT tombstone FROM budget_payees WHERE id = 'transfer-empty'",
      ).first(),
    ).resolves.toEqual({ tombstone: 1 });
  });

  it('ignores closing an already closed account', async () => {
    await workerEnv.DB.batch([
      workerEnv.DB.prepare(
        `INSERT INTO budget_accounts
         (id, name, offbudget, closed, tombstone)
         VALUES ('closed-account', 'Closed', 0, 1, 0)`,
      ),
      workerEnv.DB.prepare(
        "INSERT INTO budget_transactions (id, account_id, amount) VALUES ('closed-tx', 'closed-account', 100)",
      ),
    ]);

    const response = await SELF.fetch(
      'https://example.com/budget/entities/batch',
      {
        method: 'POST',
        headers: {
          'X-ACTUAL-TOKEN': token,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ accountCloses: [{ id: 'closed-account' }] }),
      },
    );

    expect(response.status).toBe(200);
    await expect(
      workerEnv.DB.prepare(
        "SELECT COUNT(*) AS count FROM budget_transactions WHERE account_id = 'closed-account'",
      ).first(),
    ).resolves.toEqual({ count: 1 });
    await expect(
      workerEnv.DB.prepare(
        "SELECT closed, tombstone FROM budget_accounts WHERE id = 'closed-account'",
      ).first(),
    ).resolves.toEqual({ closed: 1, tombstone: 0 });
  });

  it('force-closes an account, its transfers, and its transfer payee', async () => {
    await workerEnv.DB.batch([
      workerEnv.DB.prepare(
        `INSERT INTO budget_accounts
         (id, name, account_id, bank, account_sync_source)
         VALUES ('forced-source', 'Forced', 'external', 'bank-1', 'goCardless'),
                ('forced-target', 'Target', NULL, NULL, NULL)`,
      ),
      workerEnv.DB.prepare(
        `INSERT INTO budget_payees (id, name, transfer_acct)
         VALUES ('forced-source-payee', '', 'forced-source'),
                ('forced-target-payee', '', 'forced-target')`,
      ),
      workerEnv.DB.prepare(
        `INSERT INTO budget_transactions
         (id, account_id, payee_id, amount, transferred_id, cleared)
         VALUES ('source-tx', 'forced-source', 'forced-target-payee', -250,
                 'target-tx', 0),
                ('target-tx', 'forced-target', 'forced-source-payee', 250,
                 'source-tx', 0)`,
      ),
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
          accountCloses: [{ id: 'forced-source', forced: true }],
        }),
      },
    );

    expect(response.status).toBe(200);
    await expect(
      workerEnv.DB.prepare(
        `SELECT closed, tombstone, account_id, bank, account_sync_source
         FROM budget_accounts WHERE id = 'forced-source'`,
      ).first(),
    ).resolves.toEqual({
      closed: 1,
      tombstone: 1,
      account_id: null,
      bank: null,
      account_sync_source: null,
    });
    await expect(
      workerEnv.DB.prepare(
        `SELECT id, tombstone FROM budget_transactions
         WHERE id IN ('source-tx', 'target-tx') ORDER BY id`,
      ).all(),
    ).resolves.toMatchObject({
      results: [
        { id: 'source-tx', tombstone: 1 },
        { id: 'target-tx', tombstone: 0 },
      ],
    });
    await expect(
      workerEnv.DB.prepare(
        `SELECT payee_id, transferred_id FROM budget_transactions
         WHERE id = 'target-tx'`,
      ).first(),
    ).resolves.toEqual({ payee_id: null, transferred_id: null });
    await expect(
      workerEnv.DB.prepare(
        `SELECT id, tombstone FROM budget_payees
         WHERE id IN ('forced-source-payee', 'forced-target-payee')
         ORDER BY id`,
      ).all(),
    ).resolves.toMatchObject({
      results: [
        { id: 'forced-source-payee', tombstone: 1 },
        { id: 'forced-target-payee', tombstone: 0 },
      ],
    });
  });

  it('reorders only the matching account collection', async () => {
    await workerEnv.DB.batch([
      workerEnv.DB.prepare(
        `INSERT INTO budget_accounts
         (id, name, offbudget, closed, tombstone, sort_order)
         VALUES ('a1', 'A1', 0, 0, 0, 1), ('a2', 'A2', 0, 0, 0, 2),
                ('a3', 'A3', 0, 0, 0, 3), ('off1', 'Off1', 1, 0, 0, 1),
                ('off2', 'Off2', 1, 0, 0, 2), ('closed1', 'Closed1', 0, 1, 0, 1)`,
      ),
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
          accountMoves: [{ id: 'a3', targetId: 'a1' }],
        }),
      },
    );
    expect(response.status).toBe(200);
    const open = await workerEnv.DB.prepare(
      `SELECT id FROM budget_accounts
       WHERE offbudget = 0 AND closed = 0 AND tombstone = 0
       ORDER BY sort_order, name, id`,
    ).all<{ id: string }>();
    expect(open.results.map(row => row.id)).toEqual(['a3', 'a1', 'a2']);
    await expect(
      workerEnv.DB.prepare(
        `SELECT id, sort_order FROM budget_accounts
         WHERE id IN ('off1', 'off2', 'closed1') ORDER BY id`,
      ).all<{ id: string; sort_order: number }>(),
    ).resolves.toEqual(
      expect.objectContaining({
        results: [
          { id: 'closed1', sort_order: 1 },
          { id: 'off1', sort_order: 1 },
          { id: 'off2', sort_order: 2 },
        ],
      }),
    );
  });

  it('moves a category before the target category in its group', async () => {
    await workerEnv.DB.batch([
      workerEnv.DB.prepare(
        `INSERT INTO budget_category_groups (id, name, is_income, sort_order)
         VALUES ('group-1', 'Bills', 0, 1)`,
      ),
      workerEnv.DB.prepare(
        `INSERT INTO budget_categories
         (id, name, category_group_id, is_income, sort_order)
         VALUES ('c1', 'C1', 'group-1', 0, 1), ('c2', 'C2', 'group-1', 0, 2),
                ('c3', 'C3', 'group-1', 0, 3)`,
      ),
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
          categoryMoves: [{ id: 'c3', groupId: 'group-1', targetId: 'c1' }],
        }),
      },
    );
    expect(response.status).toBe(200);
    const rows = await workerEnv.DB.prepare(
      `SELECT id FROM budget_categories WHERE category_group_id = 'group-1'
       ORDER BY sort_order, id`,
    ).all<{ id: string }>();
    expect(rows.results.map(row => row.id)).toEqual(['c3', 'c1', 'c2']);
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
  it('stores content hashes for verified imports', async () => {
    await repository.importRows(
      'hashed-import',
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
          sortOrder: 0,
          offbudget: false,
          closed: false,
          tombstone: false,
        },
      ],
      true,
    );
    await repository.commitImport('hashed-import');
    const row = await workerEnv.DB.prepare(
      `SELECT status, source_content_hash, destination_content_hash
       FROM import_runs WHERE id = 'hashed-import'`,
    ).first<{
      status: string;
      source_content_hash: string;
      destination_content_hash: string;
    }>();
    expect(row?.status).toBe('verified');
    expect(row?.source_content_hash).toMatch(/^[a-f0-9]{64}$/);
    expect(row?.destination_content_hash).toBe(row?.source_content_hash);
  });

  it('rejects imports with missing destination relationships before replacing data', async () => {
    await workerEnv.DB.prepare(
      `INSERT INTO budget_transactions (id, account_id, amount)
       VALUES ('existing', NULL, 10)`,
    ).run();
    await repository.importRows(
      'bad-relationships',
      'transactions',
      [
        {
          id: 'transaction-1',
          accountId: 'missing-account',
          payeeId: null,
          categoryId: null,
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
      true,
    );
    await expect(repository.commitImport('bad-relationships')).rejects.toThrow(
      'Import transaction references a missing account',
    );
    const existing = await workerEnv.DB.prepare(
      "SELECT id FROM budget_transactions WHERE id = 'existing'",
    ).first();
    expect(existing).toEqual({ id: 'existing' });
    const run = await workerEnv.DB.prepare(
      "SELECT status FROM import_runs WHERE id = 'bad-relationships'",
    ).first();
    expect(run).toEqual({ status: 'started' });
  });

  it('rejects an import row that exceeds D1 limits', async () => {
    const response = await SELF.fetch('https://example.com/budget/import', {
      method: 'POST',
      headers: {
        'X-ACTUAL-TOKEN': token,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        importId: 'oversized-row',
        table: 'accounts',
        replace: true,
        rows: [
          {
            id: 'account-1',
            name: 'x'.repeat(2 * 1024 * 1024 + 1),
            accountId: null,
            balanceCurrent: null,
            balanceAvailable: null,
            balanceLimit: null,
            mask: null,
            officialName: null,
            type: null,
            subtype: null,
            bank: null,
            sortOrder: null,
            offbudget: false,
            closed: false,
            tombstone: false,
          },
        ],
      }),
    });
    expect(response.status).toBe(413);
  });
  it('commits selective table imports and rejects stale revisions', async () => {
    await workerEnv.DB.batch([
      workerEnv.DB.prepare(
        "INSERT INTO budget_accounts (id, name) VALUES ('account-keep', 'Keep')",
      ),
    ]);
    await repository.importRows(
      'partial-notes',
      'notes',
      [{ id: 'note-1', note: 'Hello' }],
      true,
    );
    const committed = await repository.commitTableImport('partial-notes', [
      'notes',
    ]);
    expect(committed).toEqual({ revision: 1, tables: { notes: 1 } });
    const snapshot = await repository.getSnapshot();
    expect(snapshot.tables.notes).toEqual([{ id: 'note-1', note: 'Hello' }]);
    expect(snapshot.accounts).toHaveLength(1);

    await repository.importRows(
      'stale-rules',
      'rules',
      [{ id: 'rule-1', conditions: [], actions: [] }],
      true,
    );
    await expect(
      repository.commitTableImport('stale-rules', ['rules'], 0),
    ).rejects.toThrow('Revision conflict');
    await expect(
      workerEnv.DB.prepare(
        "SELECT COUNT(*) AS count FROM budget_records WHERE table_name = 'rules'",
      ).first(),
    ).resolves.toEqual({ count: 0 });

    await workerEnv.DB.batch([
      workerEnv.DB.prepare(
        "INSERT INTO budget_category_groups (id, name) VALUES ('group-1', 'Bills')",
      ),
      workerEnv.DB.prepare(
        "INSERT INTO budget_categories (id, name, category_group_id) VALUES ('category-1', 'Power', 'group-1')",
      ),
    ]);
    await repository.importRows(
      'partial-transactions',
      'transactions',
      [
        {
          id: 'txn-1',
          accountId: 'account-keep',
          payeeId: null,
          categoryId: 'category-1',
          amount: -500,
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
      true,
    );
    await repository.commitTableImport('partial-transactions', [
      'transactions',
    ]);
    const afterTransactions = await repository.getSnapshot();
    expect(afterTransactions.transactions).toEqual([
      expect.objectContaining({ id: 'txn-1', accountId: 'account-keep' }),
    ]);
    expect(afterTransactions.accounts).toHaveLength(1);
    expect(afterTransactions.categories).toHaveLength(1);
  });
  it('round-trips a realistic fixture with splits, schedules, rules, tags, allocations, and metadata', async () => {
    const account = {
      id: 'fixture-account',
      name: 'Everyday Checking',
      accountId: null,
      balanceCurrent: 250000,
      balanceAvailable: null,
      balanceLimit: null,
      mask: null,
      officialName: null,
      type: 'checking',
      subtype: null,
      bank: null,
      sortOrder: 0,
      offbudget: false,
      closed: false,
      tombstone: false,
    };
    const tx = (overrides: Record<string, unknown>) => ({
      id: 'fixture-tx',
      accountId: 'fixture-account',
      payeeId: null,
      categoryId: null,
      amount: 0,
      description: null,
      notes: null,
      date: 20270115,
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
      ...overrides,
    });
    await repository.importRows('fixture-import', 'accounts', [account], true);
    await repository.importRows(
      'fixture-import',
      'category-groups',
      [
        {
          id: 'fixture-group',
          name: 'Living',
          isIncome: false,
          sortOrder: 0,
          tombstone: false,
          hidden: false,
        },
      ],
      false,
    );
    await repository.importRows(
      'fixture-import',
      'categories',
      [
        {
          id: 'fixture-food',
          name: 'Food',
          isIncome: false,
          categoryGroupId: 'fixture-group',
          sortOrder: 0,
          tombstone: false,
          hidden: false,
          goalDef: null,
          cleanupDef: null,
          templateSettings: '{"source":"ui"}',
        },
        {
          id: 'fixture-home',
          name: 'Home',
          isIncome: false,
          categoryGroupId: 'fixture-group',
          sortOrder: 1,
          tombstone: false,
          hidden: false,
          goalDef: null,
          cleanupDef: null,
          templateSettings: null,
        },
      ],
      false,
    );
    await repository.importRows(
      'fixture-import',
      'payees',
      [
        {
          id: 'fixture-payee',
          name: 'Corner Market',
          transferAccountId: null,
          favorite: true,
          learnCategories: true,
          tombstone: false,
          category: 'fixture-food',
        },
      ],
      false,
    );
    await repository.importRows(
      'fixture-import',
      'transactions',
      [
        tx({
          id: 'fixture-split',
          payeeId: 'fixture-payee',
          amount: -3000,
          isParent: true,
          notes: '#groceries',
        }),
        tx({
          id: 'fixture-split-food',
          categoryId: 'fixture-food',
          amount: -2000,
          isChild: true,
          parentId: 'fixture-split',
        }),
        tx({
          id: 'fixture-split-home',
          categoryId: 'fixture-home',
          amount: -1000,
          isChild: true,
          parentId: 'fixture-split',
        }),
        tx({
          id: 'fixture-scheduled',
          payeeId: 'fixture-payee',
          categoryId: 'fixture-food',
          amount: -1500,
          date: 20270201,
          schedule: 'fixture-schedule',
        }),
      ],
      false,
    );
    await repository.importRows(
      'fixture-import',
      'zero_budgets',
      [
        {
          id: '202701-fixture-food',
          month: 202701,
          category: 'fixture-food',
          amount: 20000,
          carryover: 1,
        },
        {
          id: '202702-fixture-food',
          month: 202702,
          category: 'fixture-food',
          amount: 20000,
          carryover: 1,
        },
      ],
      false,
    );
    await repository.importRows(
      'fixture-import',
      'schedules',
      [
        {
          id: 'fixture-schedule',
          name: 'Rent',
          next_date: 20270201,
          posts_transaction: 1,
        },
      ],
      false,
    );
    await repository.importRows(
      'fixture-import',
      'rules',
      [
        {
          id: 'fixture-rule',
          stage: 'pre',
          conditions: [{ field: 'payee', op: 'is', value: 'fixture-payee' }],
          actions: [{ op: 'set', field: 'category', value: 'fixture-food' }],
          tombstone: 0,
        },
      ],
      false,
    );
    await repository.importRows(
      'fixture-import',
      'tags',
      [{ id: 'fixture-tag', tag: 'groceries', color: '#4caf50', hidden: 0 }],
      false,
    );
    await repository.importRows(
      'fixture-import',
      'preferences',
      [{ id: 'budgetType', value: 'envelope' }],
      false,
    );
    await repository.importRows(
      'fixture-import',
      'payee_locations',
      [
        {
          id: 'fixture-location',
          payee_id: 'fixture-payee',
          latitude: 40.7,
          longitude: -74.0,
        },
      ],
      false,
    );
    await repository.commitImport('fixture-import');
    const snapshot = await repository.getSnapshot();
    expect(snapshot.accounts).toHaveLength(1);
    expect(snapshot.transactions).toHaveLength(4);
    expect(snapshot.tables.zero_budgets).toHaveLength(2);
    expect(snapshot.tables.schedules).toHaveLength(1);
    expect(snapshot.tables.rules).toHaveLength(1);
    expect(snapshot.tables.tags).toHaveLength(1);
    expect(snapshot.tables.preferences).toHaveLength(1);
    expect(snapshot.tables.payee_locations).toHaveLength(1);
  });
});
