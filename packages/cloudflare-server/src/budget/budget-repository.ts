import { Effect } from 'effect';

import { changeRegisterTransactions } from '#server/budget/register-transactions';
import { applyRulesToAddedTransactions } from '#server/budget/rule-management';
import { runD1Query, withD1Client } from '#server/effect-d1';
import { assertD1RowSize } from '#server/hosted-limits';
import {
  hashDestinationBudget,
  hashImportedBudget,
  validateDestinationBudget,
  validateImportedBudget,
} from '#server/import/import-verification';

export type BudgetTransaction = {
  id: string;
  accountId: string | null;
  payeeId: string | null;
  categoryId: string | null;
  amount: number;
  description: string | null;
  notes: string | null;
  date: number | null;
  tombstone: boolean;
  financialId?: string | null;
  type?: string | null;
  location?: string | null;
  error?: string | null;
  importedDescription?: string | null;
  startingBalanceFlag?: boolean;
  transferredId?: string | null;
  sortOrder?: number | null;
  isParent?: boolean;
  isChild?: boolean;
  parentId?: string | null;
  cleared?: boolean;
  pending?: boolean;
  reconciled?: boolean;
  schedule?: string | null;
  rawSyncedData?: string | null;
};

export type TransactionPatch = {
  accountId?: string | null;
  payeeId?: string | null;
  categoryId?: string | null;
  amount?: number;
  description?: string | null;
  notes?: string | null;
  date?: number | null;
  tombstone?: boolean;
  parentId?: string | null;
  cleared?: boolean;
  pending?: boolean;
  reconciled?: boolean;
  schedule?: string | null;
  rawSyncedData?: string | null;
};

export type BudgetAccountImport = {
  id: string;
  name: string;
  accountId: string | null;
  balanceCurrent: number | null;
  balanceAvailable: number | null;
  balanceLimit: number | null;
  mask: string | null;
  officialName: string | null;
  type: string | null;
  subtype: string | null;
  bank: string | null;
  sortOrder: number | null;
  offbudget: boolean;
  closed: boolean;
  tombstone: boolean;
  accountSyncSource?: string | null;
  lastReconciled?: string | null;
  lastSync?: string | null;
  bankSyncStatus?: string | null;
  accountGroupId?: string | null;
};

export type BudgetCategoryGroupImport = {
  id: string;
  name: string;
  isIncome: boolean;
  sortOrder: number | null;
  tombstone: boolean;
  hidden?: boolean;
};

export type BudgetCategoryImport = {
  id: string;
  name: string;
  isIncome: boolean;
  categoryGroupId: string | null;
  sortOrder: number | null;
  tombstone: boolean;
  hidden?: boolean;
  goalDef?: string | null;
  cleanupDef?: string | null;
  templateSettings?: string | null;
};

export type BudgetPayeeImport = {
  id: string;
  name: string;
  transferAccountId: string | null;
  favorite: boolean;
  learnCategories: boolean;
  tombstone: boolean;
  category?: string | null;
};

export type BudgetTransactionImport = BudgetTransaction & {
  financialId: string | null;
  type: string | null;
  location: string | null;
  error: string | null;
  importedDescription: string | null;
  startingBalanceFlag: boolean;
  transferredId: string | null;
  sortOrder: number | null;
  isParent: boolean;
  isChild: boolean;
  parentId?: string | null;
  cleared?: boolean;
  pending?: boolean;
  reconciled?: boolean;
  schedule?: string | null;
  rawSyncedData?: string | null;
};

export type BudgetImportTable =
  | 'accounts'
  | 'category-groups'
  | 'categories'
  | 'payees'
  | 'transactions'
  | AdditionalBudgetTable;

export const ADDITIONAL_BUDGET_TABLES = [
  'created_budgets',
  'banks',
  'account_groups',
  'category_mapping',
  'payee_mapping',
  'payee_locations',
  'pending_transactions',
  'zero_budget_months',
  'zero_budgets',
  'reflect_budgets',
  'notes',
  'rules',
  'schedules',
  'schedules_next_date',
  'schedules_json_paths',
  'preferences',
  'transaction_filters',
  'custom_reports',
  'dashboard_pages',
  'dashboard',
  'cleanup_groups',
  'tags',
] as const;

export type AdditionalBudgetTable = (typeof ADDITIONAL_BUDGET_TABLES)[number];

export type BudgetRecord = Record<string, unknown>;

export type BudgetImportCounts = {
  accounts: number;
  categoryGroups: number;
  categories: number;
  payees: number;
  transactions: number;
  tables?: Record<string, number>;
};

export type BudgetSnapshot = {
  accounts: BudgetAccountImport[];
  categoryGroups: BudgetCategoryGroupImport[];
  categories: BudgetCategoryImport[];
  payees: BudgetPayeeImport[];
  transactions: BudgetTransactionImport[];
  tables: Partial<Record<AdditionalBudgetTable, BudgetRecord[]>>;
  revision?: number;
};

export type BudgetSnapshotRecord = {
  id: string;
  fileId: string;
  key: string;
  checksum: string;
  revision: number;
  createdAt: string;
};

export type AccountUpdate = {
  id: string;
  name?: string;
  offbudget?: boolean;
  closed?: boolean;
  sortOrder?: number | null;
  tombstone?: boolean;
  accountSyncSource?: string | null;
  lastReconciled?: string | null;
  lastSync?: string | null;
  bankSyncStatus?: string | null;
  accountGroupId?: string | null;
};

export type CategoryUpdate = {
  id: string;
  name?: string;
  isIncome?: boolean;
  categoryGroupId?: string | null;
  sortOrder?: number | null;
  tombstone?: boolean;
  hidden?: boolean;
  goalDef?: string | null;
  cleanupDef?: string | null;
  templateSettings?: string | null;
};

export type CategoryGroupUpdate = {
  id: string;
  name?: string;
  isIncome?: boolean;
  sortOrder?: number | null;
  tombstone?: boolean;
  hidden?: boolean;
};

export type PayeeUpdate = {
  id: string;
  name?: string;
  transferAccountId?: string | null;
  favorite?: boolean;
  learnCategories?: boolean;
  tombstone?: boolean;
  category?: string | null;
};

type EntityChangeSet<Added, Updated> = {
  added?: Added[];
  updated?: Updated[];
  deleted?: Array<{ id: string; transferId?: string | null }>;
};

export type BudgetEntityChanges = {
  revision?: number;
  accounts?: EntityChangeSet<BudgetAccountImport, AccountUpdate>;
  categoryGroups?: EntityChangeSet<
    BudgetCategoryGroupImport,
    CategoryGroupUpdate
  >;
  categories?: EntityChangeSet<BudgetCategoryImport, CategoryUpdate>;
  payees?: EntityChangeSet<BudgetPayeeImport, PayeeUpdate>;
  accountMoves?: Array<{ id: string; targetId: string | null }>;
  categoryMoves?: Array<{
    id: string;
    groupId: string;
    targetId: string | null;
  }>;
  categoryGroupMoves?: Array<{ id: string; targetId: string | null }>;
  payeeMerges?: Array<{ targetId: string; mergeIds: string[] }>;
  accountCloses?: Array<{
    id: string;
    transferAccountId?: string | null;
    categoryId?: string | null;
    forced?: boolean;
  }>;
};

type EntityTable = 'accounts' | 'categoryGroups' | 'categories' | 'payees';
type EntityRow =
  | BudgetAccountImport
  | BudgetCategoryGroupImport
  | BudgetCategoryImport
  | BudgetPayeeImport;
type EntityChangeRow =
  | EntityRow
  | AccountUpdate
  | CategoryGroupUpdate
  | CategoryUpdate
  | PayeeUpdate;
type EntityRows = {
  added?: EntityRow[];
  updated?: Array<
    AccountUpdate | CategoryGroupUpdate | CategoryUpdate | PayeeUpdate
  >;
  deleted?: Array<{ id: string; transferId?: string | null }>;
};

export type TransactionChanges = {
  revision?: number;
  added?: BudgetTransactionImport[];
  updated?: TransactionUpdate[];
  deleted?: Array<{ id: string }>;
};

export type TransactionUpdate = {
  id: string;
  sortOrder?: number | null;
  isParent?: boolean;
  isChild?: boolean;
  financialId?: string | null;
  importedDescription?: string | null;
} & TransactionPatch;

type TransactionRow = {
  id: string;
  account_id: string | null;
  payee_id: string | null;
  category_id: string | null;
  amount: number;
  description: string | null;
  notes: string | null;
  date: number | null;
  tombstone: number;
};

type BudgetAccountRow = {
  id: string;
  name: string;
  account_id: string | null;
  balance_current: number | null;
  balance_available: number | null;
  balance_limit: number | null;
  mask: string | null;
  official_name: string | null;
  type: string | null;
  subtype: string | null;
  bank: string | null;
  sort_order: number | null;
  offbudget: number;
  closed: number;
  tombstone: number;
  account_sync_source: string | null;
  last_reconciled: string | null;
  last_sync: string | null;
  bank_sync_status: string | null;
  account_group_id: string | null;
};

type BudgetCategoryGroupRow = {
  id: string;
  name: string;
  is_income: number;
  sort_order: number | null;
  tombstone: number;
  hidden: number;
};

type BudgetCategoryRow = BudgetCategoryGroupRow & {
  category_group_id: string | null;
  hidden: number;
  goal_def: string | null;
  cleanup_def: string | null;
  template_settings: string | null;
};

type BudgetPayeeRow = {
  id: string;
  name: string;
  transfer_acct: string | null;
  favorite: number;
  learn_categories: number;
  tombstone: number;
  category: string | null;
};

type BudgetTransactionImportRow = TransactionRow & {
  financial_id: string | null;
  type: string | null;
  location: string | null;
  error: string | null;
  imported_description: string | null;
  starting_balance_flag: number;
  transferred_id: string | null;
  sort_order: number | null;
  is_parent: number;
  is_child: number;
  parent_id: string | null;
  cleared: number;
  pending: number;
  reconciled: number;
  schedule: string | null;
  raw_synced_data: string | null;
};

type BudgetRecordRow = {
  table_name: AdditionalBudgetTable;
  record_key: string;
  row_json: string;
};

export class D1BudgetRepository {
  constructor(private readonly database: D1Database) {}

  async getSnapshot(): Promise<BudgetSnapshot> {
    const [
      accounts,
      categoryGroups,
      categories,
      payees,
      transactions,
      records,
      revision,
    ] = await withD1Client(this.database, sql =>
      Effect.all(
        [
          sql.unsafe<BudgetAccountRow>(
            `SELECT id, name, account_id, balance_current, balance_available,
              balance_limit, mask, official_name, type, subtype, bank, sort_order, offbudget,
              closed, tombstone, account_sync_source, last_reconciled, last_sync,
              bank_sync_status, account_group_id
             FROM budget_accounts ORDER BY id`,
          ),
          sql.unsafe<BudgetCategoryGroupRow>(
            `SELECT id, name, is_income, sort_order, tombstone, hidden
             FROM budget_category_groups ORDER BY sort_order, id`,
          ),
          sql.unsafe<BudgetCategoryRow>(
            `SELECT id, name, is_income, category_group_id, sort_order, tombstone,
              hidden, goal_def, cleanup_def, template_settings
             FROM budget_categories ORDER BY sort_order, id`,
          ),
          sql.unsafe<BudgetPayeeRow>(
            `SELECT id, name, transfer_acct, favorite, learn_categories, tombstone, category
             FROM budget_payees ORDER BY name, id`,
          ),
          sql.unsafe<BudgetTransactionImportRow>(
            `SELECT id, account_id, payee_id, category_id, amount, description, notes, date,
              financial_id, type, location, error, imported_description,
              starting_balance_flag, transferred_id, sort_order, is_parent,
              is_child, tombstone, parent_id, cleared, pending, reconciled, schedule,
              raw_synced_data
             FROM budget_transactions ORDER BY date, id`,
          ),
          sql.unsafe<BudgetRecordRow>(
            'SELECT table_name, record_key, row_json FROM budget_records ORDER BY table_name, record_key',
          ),
          sql.unsafe<{ revision: number }>(
            'SELECT revision FROM budget_revisions WHERE id = ?',
            ['hosted-budget'],
          ),
        ],
        { concurrency: 'unbounded' },
      ),
    );

    return {
      accounts: accounts.map(toAccountImport),
      categoryGroups: categoryGroups.map(toCategoryGroupImport),
      categories: categories.map(toCategoryImport),
      payees: payees.map(toPayeeImport),
      transactions: transactions.map(toTransactionImport),
      tables: recordsToTables(records),
      revision: revision[0]?.revision ?? 0,
    };
  }

  async getRevision(): Promise<number> {
    const [row] = await runD1Query<{ revision: number }>(
      this.database,
      'SELECT revision FROM budget_revisions WHERE id = ?',
      ['hosted-budget'],
    );
    return row?.revision ?? 0;
  }

  private async assertRevision(expectedRevision: number | undefined) {
    const currentRevision = await this.getRevision();
    if (
      expectedRevision !== undefined &&
      expectedRevision !== currentRevision
    ) {
      throw new Error(
        `Revision conflict: expected ${expectedRevision}, current ${currentRevision}`,
      );
    }
  }

  private revisionStatement() {
    return this.database.prepare(
      `UPDATE budget_revisions SET revision = revision + 1
         WHERE id = 'hosted-budget'`,
    );
  }

  async replaceSnapshot(
    importId: string,
    snapshot: BudgetSnapshot,
  ): Promise<BudgetImportCounts> {
    const tables: Array<
      [BudgetImportTable, Parameters<D1BudgetRepository['importRows']>[2]]
    > = [
      ['accounts', snapshot.accounts],
      ['category-groups', snapshot.categoryGroups],
      ['categories', snapshot.categories],
      ['payees', snapshot.payees],
      ['transactions', snapshot.transactions],
      ...Object.entries(snapshot.tables).map(
        ([table, rows]): [BudgetImportTable, BudgetRecord[]] => [
          table as BudgetImportTable,
          rows,
        ],
      ),
    ];
    let replace = true;
    for (const [table, rows] of tables) {
      if (rows.length === 0) {
        if (replace) {
          await this.importRows(importId, table, [], true);
          replace = false;
        }
        continue;
      }
      for (let offset = 0; offset < rows.length; offset += 90) {
        await this.importRows(
          importId,
          table,
          rows.slice(offset, offset + 90),
          replace,
        );
        replace = false;
      }
    }
    if (replace) {
      await this.importRows(importId, 'accounts', [], true);
    }
    return this.commitImport(importId);
  }

  async recordSnapshot(key: string, checksum: string): Promise<number> {
    const current = await this.database
      .prepare(
        'SELECT snapshot_revision FROM budget_files WHERE id = ? AND deleted_at IS NULL',
      )
      .bind('hosted-budget')
      .first<{ snapshot_revision: number }>();
    const revision = (current?.snapshot_revision ?? 0) + 1;
    if (current === null) {
      await this.database.batch([
        this.database
          .prepare(
            `INSERT INTO budget_files
             (id, name, snapshot_revision, snapshot_key, snapshot_checksum)
             VALUES (?, ?, ?, ?, ?)`,
          )
          .bind('hosted-budget', 'Hosted Budget', revision, key, checksum),
        this.database
          .prepare(
            `INSERT INTO budget_snapshots
             (id, file_id, key, checksum, revision)
             VALUES (?, 'hosted-budget', ?, ?, ?)`,
          )
          .bind(crypto.randomUUID(), key, checksum, revision),
      ]);
    } else {
      await this.database.batch([
        this.database
          .prepare(
            `UPDATE budget_files
             SET snapshot_revision = ?, snapshot_key = ?, snapshot_checksum = ?,
               updated_at = CURRENT_TIMESTAMP
             WHERE id = ?`,
          )
          .bind(revision, key, checksum, 'hosted-budget'),
        this.database
          .prepare(
            `INSERT INTO budget_snapshots
             (id, file_id, key, checksum, revision)
             VALUES (?, 'hosted-budget', ?, ?, ?)`,
          )
          .bind(crypto.randomUUID(), key, checksum, revision),
      ]);
    }
    return revision;
  }

  async commitTableImport(
    importId: string,
    tables: BudgetImportTable[],
    expectedRevision?: number,
  ): Promise<{ revision: number; tables: Record<string, number> }> {
    const importRun = await this.database
      .prepare("SELECT id FROM import_runs WHERE id = ? AND status = 'started'")
      .bind(importId)
      .first<{ id: string }>();
    if (importRun === null) {
      throw new Error(`Import not found: ${importId}`);
    }
    const supported = new Set<BudgetImportTable>([
      'accounts',
      'category-groups',
      'categories',
      'payees',
      'transactions',
      ...ADDITIONAL_BUDGET_TABLES,
    ]);
    const selected = [...new Set(tables)];
    if (
      selected.length === 0 ||
      selected.some(table => !supported.has(table))
    ) {
      throw new Error('Import table is not supported');
    }
    const currentRevision = await this.getRevision();
    if (
      expectedRevision !== undefined &&
      expectedRevision !== currentRevision
    ) {
      throw new Error(
        `Revision conflict: expected ${expectedRevision}, current ${currentRevision}`,
      );
    }
    await validatePartialImport(this.database, importId, selected);

    const statements: D1PreparedStatement[] = [];
    for (const table of selected) {
      if (table === 'accounts') {
        statements.push(
          this.database.prepare('DELETE FROM budget_accounts'),
          this.database.prepare(ACCOUNT_INSERT_SELECT).bind(importId),
        );
      } else if (table === 'category-groups') {
        statements.push(
          this.database.prepare('DELETE FROM budget_category_groups'),
          this.database.prepare(CATEGORY_GROUP_INSERT_SELECT).bind(importId),
        );
      } else if (table === 'categories') {
        statements.push(
          this.database.prepare('DELETE FROM budget_categories'),
          this.database.prepare(CATEGORY_INSERT_SELECT).bind(importId),
        );
      } else if (table === 'payees') {
        statements.push(
          this.database.prepare('DELETE FROM budget_payees'),
          this.database.prepare(PAYEE_INSERT_SELECT).bind(importId),
        );
      } else if (table === 'transactions') {
        statements.push(
          this.database.prepare('DELETE FROM budget_transactions'),
          this.database.prepare(TRANSACTION_INSERT_SELECT).bind(importId),
        );
      } else {
        statements.push(
          this.database
            .prepare('DELETE FROM budget_records WHERE table_name = ?')
            .bind(table),
          this.database
            .prepare(
              `INSERT OR REPLACE INTO budget_records
                 (table_name, record_key, row_json)
               SELECT table_name, record_key, row_json
               FROM budget_import_records
               WHERE import_id = ? AND table_name = ?`,
            )
            .bind(importId, table),
        );
      }
    }
    statements.push(
      this.database
        .prepare('DELETE FROM budget_import_accounts WHERE import_id = ?')
        .bind(importId),
      this.database
        .prepare(
          'DELETE FROM budget_import_category_groups WHERE import_id = ?',
        )
        .bind(importId),
      this.database
        .prepare('DELETE FROM budget_import_categories WHERE import_id = ?')
        .bind(importId),
      this.database
        .prepare('DELETE FROM budget_import_payees WHERE import_id = ?')
        .bind(importId),
      this.database
        .prepare('DELETE FROM budget_import_transactions WHERE import_id = ?')
        .bind(importId),
      this.database
        .prepare('DELETE FROM budget_import_records WHERE import_id = ?')
        .bind(importId),
      this.database
        .prepare(
          `UPDATE import_runs SET status = 'verified',
             completed_at = CURRENT_TIMESTAMP, destination_content_hash = 'table-sync'
           WHERE id = ?`,
        )
        .bind(importId),
      this.revisionStatement(),
    );
    await this.database.batch(statements);
    const counts: Record<string, number> = {};
    for (const table of selected) {
      counts[table] = await countTableRows(this.database, table);
    }
    return { revision: await this.getRevision(), tables: counts };
  }

  async listSnapshots(limit = 100): Promise<BudgetSnapshotRecord[]> {
    const { results } = await this.database
      .prepare(
        `SELECT id, file_id, key, checksum, revision, created_at
         FROM budget_snapshots WHERE file_id = 'hosted-budget'
         ORDER BY created_at DESC, revision DESC LIMIT ?`,
      )
      .bind(Math.min(Math.max(limit, 1), 500))
      .all<{
        id: string;
        file_id: string;
        key: string;
        checksum: string;
        revision: number;
        created_at: string;
      }>();
    return results.map(row => ({
      id: row.id,
      fileId: row.file_id,
      key: row.key,
      checksum: row.checksum,
      revision: row.revision,
      createdAt: row.created_at,
    }));
  }

  async listTransactions(limit = 100): Promise<BudgetTransaction[]> {
    const results = await runD1Query<TransactionRow>(
      this.database,
      `SELECT id, account_id, payee_id, category_id, amount, description, notes, date, tombstone
         FROM budget_transactions
         ORDER BY date DESC, id
         LIMIT ?`,
      [normaliseLimit(limit)],
    );
    return results.map(toTransaction);
  }

  async updateTransaction(
    transactionId: string,
    patch: TransactionPatch,
  ): Promise<BudgetTransaction> {
    const fields = [
      ['accountId', 'account_id', patch.accountId],
      ['payeeId', 'payee_id', patch.payeeId],
      ['categoryId', 'category_id', patch.categoryId],
      ['amount', 'amount', patch.amount],
      ['description', 'description', patch.description],
      ['notes', 'notes', patch.notes],
      ['date', 'date', patch.date],
      [
        'tombstone',
        'tombstone',
        patch.tombstone === undefined ? undefined : patch.tombstone ? 1 : 0,
      ],
    ] as const;
    if (fields.every(([, , value]) => value === undefined)) {
      throw new Error('Transaction update cannot be empty');
    }
    assertD1RowSize(patch, 'Transaction update');
    validatePatch(patch);
    await validateReference(
      this.database,
      'budget_transactions',
      transactionId,
      'Transaction',
      false,
    );
    const values: (string | number | null)[] = [];
    for (const [, , value] of fields) {
      values.push(
        value === undefined ? 0 : 1,
        value === undefined ? null : value,
      );
    }
    values.push(transactionId);
    const [result] = await this.database.batch([
      this.database
        .prepare(
          `UPDATE budget_transactions SET
             account_id = CASE WHEN ? THEN ? ELSE account_id END,
             payee_id = CASE WHEN ? THEN ? ELSE payee_id END,
             category_id = CASE WHEN ? THEN ? ELSE category_id END,
             amount = CASE WHEN ? THEN ? ELSE amount END,
             description = CASE WHEN ? THEN ? ELSE description END,
             notes = CASE WHEN ? THEN ? ELSE notes END,
             date = CASE WHEN ? THEN ? ELSE date END,
             tombstone = CASE WHEN ? THEN ? ELSE tombstone END
           WHERE id = ?`,
        )
        .bind(...values),
      this.revisionStatement(),
    ]);
    if (result.meta.changes !== 1) {
      throw new Error(`Transaction not found: ${transactionId}`);
    }

    const row = await this.database
      .prepare(
        `SELECT id, account_id, payee_id, category_id, amount, description, notes, date, tombstone
         FROM budget_transactions WHERE id = ?`,
      )
      .bind(transactionId)
      .first<TransactionRow>();
    if (row === null) {
      throw new Error(`Transaction not found: ${transactionId}`);
    }
    return toTransaction(row);
  }

  async applyTransactionChanges(
    changes: TransactionChanges,
    browserRegister = false,
  ): Promise<number> {
    const initialAdded = changes.added ?? [];
    const added =
      initialAdded.length > 0
        ? await applyRulesToAddedTransactions(this.database, initialAdded)
        : initialAdded;
    const updated = changes.updated ?? [];
    const deleted = changes.deleted ?? [];
    const totalChanges = added.length + updated.length + deleted.length;
    if (totalChanges > 90) {
      throw new Error('Transaction batches must contain 90 changes or fewer');
    }
    const nextChanges = { ...changes, added };
    if (browserRegister) {
      return changeRegisterTransactions(this.database, nextChanges);
    }
    await this.assertRevision(changes.revision);
    assertD1RowSize(changes, 'Transaction changes');
    await validateTransactionChanges(this.database, nextChanges);

    const statements = [
      ...deleted.map(transaction =>
        this.database
          .prepare('UPDATE budget_transactions SET tombstone = 1 WHERE id = ?')
          .bind(transaction.id),
      ),
      ...added.map(transaction =>
        transactionStatement(this.database, transaction),
      ),
      ...updated.map(transaction =>
        transactionUpdateStatement(this.database, transaction),
      ),
    ];
    if (statements.length > 0) {
      statements.push(this.revisionStatement());
      await this.database.batch(statements);
    }
    return totalChanges;
  }

  async applyEntityChanges(changes: BudgetEntityChanges): Promise<number> {
    const statements: D1PreparedStatement[] = [];
    const operationCount = entityOperationCount(changes);
    if (operationCount > 90) {
      throw new Error('Entity batches must contain 90 changes or fewer');
    }
    await this.assertRevision(changes.revision);
    assertD1RowSize(changes, 'Entity changes');
    await validateEntityChanges(this.database, changes);

    for (const move of changes.accountMoves ?? []) {
      await addMoveStatements(
        this.database,
        statements,
        'budget_accounts',
        move,
      );
    }
    for (const move of changes.categoryMoves ?? []) {
      await addMoveStatements(
        this.database,
        statements,
        'budget_categories',
        move,
        {
          groupId: move.groupId,
        },
      );
    }
    for (const move of changes.categoryGroupMoves ?? []) {
      await addMoveStatements(
        this.database,
        statements,
        'budget_category_groups',
        move,
      );
    }

    for (const close of changes.accountCloses ?? []) {
      await addAccountCloseStatements(this.database, statements, close);
    }

    for (const merge of changes.payeeMerges ?? []) {
      await addPayeeMergeStatements(this.database, statements, merge);
    }

    for (const entity of entityTables(changes)) {
      for (const row of entity.rows.deleted ?? []) {
        if (
          entity.table === 'categories' ||
          entity.table === 'categoryGroups'
        ) {
          const ids =
            entity.table === 'categoryGroups'
              ? await idsInCategoryGroup(this.database, row.id)
              : [row.id];
          for (const id of ids) {
            if (row.transferId) {
              statements.push(
                this.database
                  .prepare(
                    'UPDATE budget_transactions SET category_id = ? WHERE category_id = ?',
                  )
                  .bind(row.transferId, id),
              );
              await remapRecordReferences(
                this.database,
                statements,
                'category_mapping',
                ['transferId', 'transfer_id'],
                [id],
                row.transferId,
              );
            }
          }
        }
        statements.push(
          ...deleteEntityStatements(
            this.database,
            entity.table,
            row.id,
            row.transferId,
          ),
        );
      }
      for (const row of entity.rows.added ?? []) {
        statements.push(
          entityInsertStatement(this.database, entity.table, row),
        );
      }
      for (const row of entity.rows.updated ?? []) {
        statements.push(
          entityUpdateStatement(this.database, entity.table, row),
        );
      }
    }

    if (statements.length > 0) {
      statements.push(this.revisionStatement());
      await this.database.batch(statements);
    }
    return operationCount;
  }

  async importRows(
    importId: string,
    table: BudgetImportTable,
    rows: Array<
      | BudgetAccountImport
      | BudgetCategoryGroupImport
      | BudgetCategoryImport
      | BudgetPayeeImport
      | BudgetTransactionImport
      | BudgetRecord
    >,
    replace: boolean,
  ): Promise<number> {
    if (rows.length > 90) {
      throw new Error('Import batches must contain 90 rows or fewer');
    }
    for (const row of rows) {
      assertD1RowSize(row, 'Import row');
    }

    const stagingTable = stagingTableFor(table);
    const statements = replace
      ? [
          this.database
            .prepare(
              `INSERT OR REPLACE INTO import_runs
               (id, source_fingerprint, status) VALUES (?, ?, 'started')`,
            )
            .bind(importId, 'browser-d1-import'),
          this.database
            .prepare('DELETE FROM budget_import_accounts WHERE import_id = ?')
            .bind(importId),
          this.database
            .prepare(
              'DELETE FROM budget_import_category_groups WHERE import_id = ?',
            )
            .bind(importId),
          this.database
            .prepare('DELETE FROM budget_import_categories WHERE import_id = ?')
            .bind(importId),
          this.database
            .prepare('DELETE FROM budget_import_payees WHERE import_id = ?')
            .bind(importId),
          this.database
            .prepare(
              'DELETE FROM budget_import_transactions WHERE import_id = ?',
            )
            .bind(importId),
          this.database
            .prepare('DELETE FROM budget_import_records WHERE import_id = ?')
            .bind(importId),
        ]
      : [];

    for (const row of rows) {
      statements.push(
        importStatement(this.database, stagingTable, table, row, importId),
      );
    }
    await this.database.batch(statements);
    return rows.length;
  }

  async commitImport(importId: string): Promise<BudgetImportCounts> {
    const importRun = await this.database
      .prepare("SELECT id FROM import_runs WHERE id = ? AND status = 'started'")
      .bind(importId)
      .first<{ id: string }>();
    if (importRun === null) {
      throw new Error(`Import not found: ${importId}`);
    }

    await validateImportedBudget(this.database, importId);
    const sourceContentHash = await hashImportedBudget(this.database, importId);

    await this.database.batch([
      this.database.prepare('DELETE FROM budget_transactions'),
      this.database.prepare('DELETE FROM budget_payees'),
      this.database.prepare('DELETE FROM budget_categories'),
      this.database.prepare('DELETE FROM budget_category_groups'),
      this.database.prepare('DELETE FROM budget_accounts'),
      this.database.prepare('DELETE FROM budget_records'),
      this.database
        .prepare(
          `INSERT OR REPLACE INTO budget_accounts
          (id, name, account_id, balance_current, balance_available, balance_limit,
           mask, official_name, type, subtype, bank, sort_order, offbudget,
           closed, tombstone, account_sync_source, last_reconciled, last_sync,
           bank_sync_status, account_group_id)
          SELECT id, name, account_id, balance_current, balance_available,
            balance_limit, mask, official_name, type, subtype, bank, sort_order, offbudget,
            closed, tombstone, account_sync_source, last_reconciled, last_sync,
            bank_sync_status, account_group_id
          FROM budget_import_accounts WHERE import_id = ?`,
        )
        .bind(importId),
      this.database
        .prepare(
          `INSERT OR REPLACE INTO budget_category_groups
          SELECT id, name, is_income, sort_order, tombstone, hidden
          FROM budget_import_category_groups WHERE import_id = ?`,
        )
        .bind(importId),
      this.database
        .prepare(
          `INSERT OR REPLACE INTO budget_categories
          SELECT id, name, is_income, category_group_id, sort_order, tombstone,
            hidden, goal_def, cleanup_def, template_settings
          FROM budget_import_categories WHERE import_id = ?`,
        )
        .bind(importId),
      this.database
        .prepare(
          `INSERT OR REPLACE INTO budget_payees
          SELECT id, name, transfer_acct, favorite, learn_categories, tombstone, category
          FROM budget_import_payees WHERE import_id = ?`,
        )
        .bind(importId),
      this.database
        .prepare(
          `INSERT OR REPLACE INTO budget_transactions
         (id, account_id, payee_id, category_id, amount, description, notes, date,
            financial_id, type, location, error, imported_description,
            starting_balance_flag, transferred_id, sort_order, is_parent,
            is_child, tombstone, parent_id, cleared, pending, reconciled, schedule,
            raw_synced_data)
          SELECT id, account_id, payee_id, category_id, amount, description, notes, date,
            financial_id, type, location, error, imported_description,
            starting_balance_flag, transferred_id, sort_order, is_parent,
            is_child, tombstone, parent_id, cleared, pending, reconciled, schedule,
            raw_synced_data
          FROM budget_import_transactions WHERE import_id = ?`,
        )
        .bind(importId),
      this.database
        .prepare(
          `INSERT OR REPLACE INTO budget_records (table_name, record_key, row_json)
           SELECT table_name, record_key, row_json
           FROM budget_import_records WHERE import_id = ?`,
        )
        .bind(importId),
      this.revisionStatement(),
    ]);

    await validateDestinationBudget(this.database);
    const destinationContentHash = await hashDestinationBudget(this.database);
    if (sourceContentHash !== destinationContentHash) {
      throw new Error('Import content hash verification failed');
    }

    await this.database.batch([
      this.database
        .prepare('DELETE FROM budget_import_accounts WHERE import_id = ?')
        .bind(importId),
      this.database
        .prepare(
          'DELETE FROM budget_import_category_groups WHERE import_id = ?',
        )
        .bind(importId),
      this.database
        .prepare('DELETE FROM budget_import_categories WHERE import_id = ?')
        .bind(importId),
      this.database
        .prepare('DELETE FROM budget_import_payees WHERE import_id = ?')
        .bind(importId),
      this.database
        .prepare('DELETE FROM budget_import_transactions WHERE import_id = ?')
        .bind(importId),
      this.database
        .prepare('DELETE FROM budget_import_records WHERE import_id = ?')
        .bind(importId),
      this.database
        .prepare(
          `UPDATE import_runs
           SET status = 'verified', completed_at = CURRENT_TIMESTAMP,
               source_content_hash = ?, destination_content_hash = ?
           WHERE id = ?`,
        )
        .bind(sourceContentHash, destinationContentHash, importId),
    ]);

    const [accounts, categoryGroups, categories, payees, transactions, tables] =
      await Promise.all([
        this.database
          .prepare('SELECT COUNT(*) AS count FROM budget_accounts')
          .first<{ count: number }>(),
        this.database
          .prepare('SELECT COUNT(*) AS count FROM budget_category_groups')
          .first<{ count: number }>(),
        this.database
          .prepare('SELECT COUNT(*) AS count FROM budget_categories')
          .first<{ count: number }>(),
        this.database
          .prepare('SELECT COUNT(*) AS count FROM budget_payees')
          .first<{ count: number }>(),
        this.database
          .prepare('SELECT COUNT(*) AS count FROM budget_transactions')
          .first<{ count: number }>(),
        this.database
          .prepare(
            'SELECT table_name, COUNT(*) AS count FROM budget_records GROUP BY table_name',
          )
          .all<{ table_name: string; count: number }>(),
      ]);
    const counts: BudgetImportCounts = {
      accounts: accounts?.count ?? 0,
      categoryGroups: categoryGroups?.count ?? 0,
      categories: categories?.count ?? 0,
      payees: payees?.count ?? 0,
      transactions: transactions?.count ?? 0,
    };
    if (tables.results.length > 0) {
      counts.tables = Object.fromEntries(
        tables.results.map(row => [row.table_name, row.count]),
      );
    }
    return counts;
  }
}

const ACCOUNT_INSERT_SELECT = `INSERT OR REPLACE INTO budget_accounts
  (id, name, account_id, balance_current, balance_available, balance_limit,
   mask, official_name, type, subtype, bank, sort_order, offbudget, closed,
   tombstone, account_sync_source, last_reconciled, last_sync, bank_sync_status,
   account_group_id)
  SELECT id, name, account_id, balance_current, balance_available, balance_limit,
    mask, official_name, type, subtype, bank, sort_order, offbudget, closed,
    tombstone, account_sync_source, last_reconciled, last_sync, bank_sync_status,
    account_group_id
  FROM budget_import_accounts WHERE import_id = ?`;

const CATEGORY_GROUP_INSERT_SELECT = `INSERT OR REPLACE INTO budget_category_groups
  (id, name, is_income, sort_order, tombstone, hidden)
  SELECT id, name, is_income, sort_order, tombstone, hidden
  FROM budget_import_category_groups WHERE import_id = ?`;

const CATEGORY_INSERT_SELECT = `INSERT OR REPLACE INTO budget_categories
  (id, name, is_income, category_group_id, sort_order, tombstone, hidden,
   goal_def, cleanup_def, template_settings)
  SELECT id, name, is_income, category_group_id, sort_order, tombstone, hidden,
    goal_def, cleanup_def, template_settings
  FROM budget_import_categories WHERE import_id = ?`;

const PAYEE_INSERT_SELECT = `INSERT OR REPLACE INTO budget_payees
  (id, name, transfer_acct, favorite, learn_categories, tombstone, category)
  SELECT id, name, transfer_acct, favorite, learn_categories, tombstone, category
  FROM budget_import_payees WHERE import_id = ?`;

const TRANSACTION_INSERT_SELECT = `INSERT OR REPLACE INTO budget_transactions
  (id, account_id, payee_id, category_id, amount, description, notes, date,
   financial_id, type, location, error, imported_description,
   starting_balance_flag, transferred_id, sort_order, is_parent, is_child,
   tombstone, parent_id, cleared, pending, reconciled, schedule, raw_synced_data)
  SELECT id, account_id, payee_id, category_id, amount, description, notes, date,
    financial_id, type, location, error, imported_description,
    starting_balance_flag, transferred_id, sort_order, is_parent, is_child,
    tombstone, parent_id, cleared, pending, reconciled, schedule, raw_synced_data
  FROM budget_import_transactions WHERE import_id = ?`;

async function countTableRows(
  database: D1Database,
  table: BudgetImportTable,
): Promise<number> {
  let row: { count: number } | null;
  if (table === 'accounts') {
    row = await database
      .prepare('SELECT COUNT(*) AS count FROM budget_accounts')
      .first<{ count: number }>();
  } else if (table === 'category-groups') {
    row = await database
      .prepare('SELECT COUNT(*) AS count FROM budget_category_groups')
      .first<{ count: number }>();
  } else if (table === 'categories') {
    row = await database
      .prepare('SELECT COUNT(*) AS count FROM budget_categories')
      .first<{ count: number }>();
  } else if (table === 'payees') {
    row = await database
      .prepare('SELECT COUNT(*) AS count FROM budget_payees')
      .first<{ count: number }>();
  } else if (table === 'transactions') {
    row = await database
      .prepare('SELECT COUNT(*) AS count FROM budget_transactions')
      .first<{ count: number }>();
  } else {
    row = await database
      .prepare(
        'SELECT COUNT(*) AS count FROM budget_records WHERE table_name = ?',
      )
      .bind(table)
      .first<{ count: number }>();
  }
  return row?.count ?? 0;
}

async function validatePartialImport(
  database: D1Database,
  importId: string,
  selected: BudgetImportTable[],
): Promise<void> {
  const includes = (table: BudgetImportTable) => selected.includes(table);
  const fail = (message: string): never => {
    throw new Error(message);
  };
  for (const table of selected) {
    if (
      table === 'accounts' ||
      table === 'category-groups' ||
      table === 'categories' ||
      table === 'payees' ||
      table === 'transactions'
    ) {
      await validateUniqueStagedIds(database, table, importId);
      await validateStagedCoreRows(database, table, importId);
    }
  }
  if (includes('categories')) {
    const sql = includes('category-groups')
      ? `SELECT c.id FROM budget_import_categories c
         LEFT JOIN budget_import_category_groups g
           ON g.import_id = c.import_id AND g.id = c.category_group_id
         WHERE c.import_id = ? AND c.category_group_id IS NOT NULL AND g.id IS NULL LIMIT 1`
      : `SELECT c.id FROM budget_import_categories c
         LEFT JOIN budget_category_groups g ON g.id = c.category_group_id
         WHERE c.import_id = ? AND c.category_group_id IS NOT NULL AND g.id IS NULL LIMIT 1`;
    if ((await database.prepare(sql).bind(importId).first()) !== null) {
      fail('Import category references a missing category group');
    }
  }
  if (includes('payees')) {
    const sql = includes('accounts')
      ? `SELECT p.id FROM budget_import_payees p
         LEFT JOIN budget_import_accounts a
           ON a.import_id = p.import_id AND a.id = p.transfer_acct
         WHERE p.import_id = ? AND p.transfer_acct IS NOT NULL AND a.id IS NULL LIMIT 1`
      : `SELECT p.id FROM budget_import_payees p
         LEFT JOIN budget_accounts a ON a.id = p.transfer_acct
         WHERE p.import_id = ? AND p.transfer_acct IS NOT NULL AND a.id IS NULL LIMIT 1`;
    if ((await database.prepare(sql).bind(importId).first()) !== null) {
      fail('Import payee references a missing transfer account');
    }
  }
  if (includes('transactions')) {
    // Use a static query per join source to avoid dynamic table identifiers.
    const accountSql = includes('accounts')
      ? `SELECT t.id FROM budget_import_transactions t LEFT JOIN budget_import_accounts a ON a.import_id = t.import_id AND a.id = t.account_id WHERE t.import_id = ? AND t.account_id IS NOT NULL AND a.id IS NULL LIMIT 1`
      : `SELECT t.id FROM budget_import_transactions t LEFT JOIN budget_accounts a ON a.id = t.account_id WHERE t.import_id = ? AND t.account_id IS NOT NULL AND a.id IS NULL LIMIT 1`;
    const payeeSql = includes('payees')
      ? `SELECT t.id FROM budget_import_transactions t LEFT JOIN budget_import_payees p ON p.import_id = t.import_id AND p.id = t.payee_id WHERE t.import_id = ? AND t.payee_id IS NOT NULL AND p.id IS NULL LIMIT 1`
      : `SELECT t.id FROM budget_import_transactions t LEFT JOIN budget_payees p ON p.id = t.payee_id WHERE t.import_id = ? AND t.payee_id IS NOT NULL AND p.id IS NULL LIMIT 1`;
    const categorySql = includes('categories')
      ? `SELECT t.id FROM budget_import_transactions t LEFT JOIN budget_import_categories c ON c.import_id = t.import_id AND c.id = t.category_id WHERE t.import_id = ? AND t.category_id IS NOT NULL AND c.id IS NULL LIMIT 1`
      : `SELECT t.id FROM budget_import_transactions t LEFT JOIN budget_categories c ON c.id = t.category_id WHERE t.import_id = ? AND t.category_id IS NOT NULL AND c.id IS NULL LIMIT 1`;
    if ((await database.prepare(accountSql).bind(importId).first()) !== null) {
      fail('Import transaction references a missing account');
    }
    if ((await database.prepare(payeeSql).bind(importId).first()) !== null) {
      fail('Import transaction references a missing payee');
    }
    if ((await database.prepare(categorySql).bind(importId).first()) !== null) {
      fail('Import transaction references a missing category');
    }
    if (
      (await database
        .prepare(
          `SELECT t.id FROM budget_import_transactions t LEFT JOIN budget_import_transactions p ON p.import_id = t.import_id AND p.id = t.parent_id WHERE t.import_id = ? AND t.parent_id IS NOT NULL AND p.id IS NULL LIMIT 1`,
        )
        .bind(importId)
        .first()) !== null
    ) {
      fail('Import transaction references a missing parent transaction');
    }
    if (
      (await database
        .prepare(
          `SELECT t.id FROM budget_import_transactions t LEFT JOIN budget_import_transactions p ON p.import_id = t.import_id AND p.id = t.transferred_id WHERE t.import_id = ? AND t.transferred_id IS NOT NULL AND p.id IS NULL LIMIT 1`,
        )
        .bind(importId)
        .first()) !== null
    ) {
      fail('Import transaction references a missing transfer counterpart');
    }
  }
  if (selected.some(table => !isCoreTable(table))) {
    const record = await database
      .prepare(
        `SELECT record_key FROM budget_import_records WHERE import_id = ? AND (json_valid(row_json) = 0 OR json_type(row_json) != 'object') LIMIT 1`,
      )
      .bind(importId)
      .first();
    if (record !== null) fail('Import record is not a JSON object');
    const duplicate = await database
      .prepare(
        `SELECT record_key FROM budget_import_records WHERE import_id = ? GROUP BY table_name, record_key HAVING COUNT(*) > 1 LIMIT 1`,
      )
      .bind(importId)
      .first();
    if (duplicate !== null) fail('Import contains duplicate record keys');
  }
}

function isCoreTable(table: BudgetImportTable): boolean {
  return [
    'accounts',
    'category-groups',
    'categories',
    'payees',
    'transactions',
  ].includes(table);
}

async function validateUniqueStagedIds(
  database: D1Database,
  table: BudgetImportTable,
  importId: string,
): Promise<void> {
  let row: unknown;
  if (table === 'accounts') {
    row = await database
      .prepare(
        'SELECT id FROM budget_import_accounts WHERE import_id = ? GROUP BY id HAVING COUNT(*) > 1 LIMIT 1',
      )
      .bind(importId)
      .first();
  } else if (table === 'category-groups') {
    row = await database
      .prepare(
        'SELECT id FROM budget_import_category_groups WHERE import_id = ? GROUP BY id HAVING COUNT(*) > 1 LIMIT 1',
      )
      .bind(importId)
      .first();
  } else if (table === 'categories') {
    row = await database
      .prepare(
        'SELECT id FROM budget_import_categories WHERE import_id = ? GROUP BY id HAVING COUNT(*) > 1 LIMIT 1',
      )
      .bind(importId)
      .first();
  } else if (table === 'payees') {
    row = await database
      .prepare(
        'SELECT id FROM budget_import_payees WHERE import_id = ? GROUP BY id HAVING COUNT(*) > 1 LIMIT 1',
      )
      .bind(importId)
      .first();
  } else {
    row = await database
      .prepare(
        'SELECT id FROM budget_import_transactions WHERE import_id = ? GROUP BY id HAVING COUNT(*) > 1 LIMIT 1',
      )
      .bind(importId)
      .first();
  }
  if (row !== null) throw new Error('Import contains duplicate row ids');
}

async function validateStagedCoreRows(
  database: D1Database,
  table: BudgetImportTable,
  importId: string,
): Promise<void> {
  let row: unknown;
  if (table === 'transactions') {
    row = await database
      .prepare(
        `SELECT id FROM budget_import_transactions WHERE import_id = ? AND (id IS NULL OR id = '' OR typeof(amount) != 'integer' OR (date IS NOT NULL AND typeof(date) != 'integer') OR (tombstone NOT IN (0, 1))) LIMIT 1`,
      )
      .bind(importId)
      .first();
  } else if (table === 'accounts') {
    row = await database
      .prepare(
        "SELECT id FROM budget_import_accounts WHERE import_id = ? AND (id IS NULL OR id = '') LIMIT 1",
      )
      .bind(importId)
      .first();
  } else if (table === 'category-groups') {
    row = await database
      .prepare(
        "SELECT id FROM budget_import_category_groups WHERE import_id = ? AND (id IS NULL OR id = '') LIMIT 1",
      )
      .bind(importId)
      .first();
  } else if (table === 'categories') {
    row = await database
      .prepare(
        "SELECT id FROM budget_import_categories WHERE import_id = ? AND (id IS NULL OR id = '') LIMIT 1",
      )
      .bind(importId)
      .first();
  } else {
    row = await database
      .prepare(
        "SELECT id FROM budget_import_payees WHERE import_id = ? AND (id IS NULL OR id = '') LIMIT 1",
      )
      .bind(importId)
      .first();
  }
  if (row !== null) throw new Error('Import row is invalid');
}

function entityTables(changes: BudgetEntityChanges): Array<{
  table: EntityTable;
  rows: EntityRows;
}> {
  return [
    { table: 'accounts', rows: changes.accounts ?? {} },
    { table: 'categoryGroups', rows: changes.categoryGroups ?? {} },
    { table: 'categories', rows: changes.categories ?? {} },
    { table: 'payees', rows: changes.payees ?? {} },
  ];
}

function entityOperationCount(changes: BudgetEntityChanges): number {
  return entityTables(changes).reduce(
    (count, { rows }) =>
      count +
      (rows.added?.length ?? 0) +
      (rows.updated?.length ?? 0) +
      (rows.deleted?.length ?? 0),
    (changes.accountMoves?.length ?? 0) +
      (changes.categoryMoves?.length ?? 0) +
      (changes.categoryGroupMoves?.length ?? 0) +
      (changes.payeeMerges ?? []).reduce(
        (count, merge) =>
          count + (Array.isArray(merge.mergeIds) ? merge.mergeIds.length : 1),
        0,
      ) +
      (changes.accountCloses?.length ?? 0),
  );
}

async function validateTransactionChanges(
  database: D1Database,
  changes: TransactionChanges,
): Promise<void> {
  const changedIds = new Set<string>();
  for (const transaction of [
    ...(changes.added ?? []),
    ...(changes.updated ?? []),
  ]) {
    if (typeof transaction.id === 'string') changedIds.add(transaction.id);
  }
  for (const transaction of changes.added ?? []) {
    validateTransactionFields(transaction, 'Transaction added row');
    if (!transaction.id || !Number.isSafeInteger(transaction.amount)) {
      throw new Error('Transaction added row is invalid');
    }
    await validateReference(
      database,
      'budget_accounts',
      transaction.accountId,
      'Transaction account',
    );
    await validateReference(
      database,
      'budget_payees',
      transaction.payeeId,
      'Transaction payee',
    );
    await validateReference(
      database,
      'budget_categories',
      transaction.categoryId,
      'Transaction category',
    );
    await validateTransactionLinks(database, transaction, changedIds);
  }
  for (const transaction of changes.updated ?? []) {
    validateTransactionFields(transaction, 'Transaction update');
    await validateReference(
      database,
      'budget_transactions',
      transaction.id,
      'Transaction',
      false,
    );
    await validateReference(
      database,
      'budget_accounts',
      transaction.accountId,
      'Transaction account',
    );
    await validateReference(
      database,
      'budget_payees',
      transaction.payeeId,
      'Transaction payee',
    );
    await validateReference(
      database,
      'budget_categories',
      transaction.categoryId,
      'Transaction category',
    );
    await validateTransactionLinks(database, transaction, changedIds);
  }
  for (const transaction of changes.deleted ?? []) {
    requireId(transaction.id, 'Transaction');
    await validateReference(
      database,
      'budget_transactions',
      transaction.id,
      'Transaction',
      false,
    );
  }
}

function validateTransactionFields(
  transaction: Record<string, unknown>,
  label: string,
): void {
  requireId(transaction.id, label);
  for (const [name, value] of [
    ['tombstone', transaction.tombstone],
    ['startingBalanceFlag', transaction.startingBalanceFlag],
    ['isParent', transaction.isParent],
    ['isChild', transaction.isChild],
    ['cleared', transaction.cleared],
    ['pending', transaction.pending],
    ['reconciled', transaction.reconciled],
  ] as const) {
    if (value !== undefined && typeof value !== 'boolean') {
      throw new Error(`${label} ${name} must be a boolean`);
    }
  }
  if (
    transaction.amount !== undefined &&
    (typeof transaction.amount !== 'number' ||
      !Number.isSafeInteger(transaction.amount))
  ) {
    throw new Error(`${label} amount must be a safe integer`);
  }
  if (
    transaction.date !== undefined &&
    transaction.date !== null &&
    (typeof transaction.date !== 'number' ||
      !Number.isSafeInteger(transaction.date))
  ) {
    throw new Error(`${label} date must be a safe integer or null`);
  }
  if (
    transaction.sortOrder !== undefined &&
    transaction.sortOrder !== null &&
    (typeof transaction.sortOrder !== 'number' ||
      !Number.isFinite(transaction.sortOrder))
  ) {
    throw new Error(`${label} sortOrder must be a finite number or null`);
  }
  for (const [name, value] of [
    ['accountId', transaction.accountId],
    ['payeeId', transaction.payeeId],
    ['categoryId', transaction.categoryId],
    ['description', transaction.description],
    ['notes', transaction.notes],
    ['parentId', transaction.parentId],
    ['schedule', transaction.schedule],
    ['rawSyncedData', transaction.rawSyncedData],
    ['financialId', transaction.financialId],
    ['type', transaction.type],
    ['location', transaction.location],
    ['error', transaction.error],
    ['importedDescription', transaction.importedDescription],
    ['transferredId', transaction.transferredId],
  ] as const) {
    if (value === undefined || value === null) continue;
    if (typeof value !== 'string') {
      throw new Error(`${label} ${name} must be a string or null`);
    }
    if (
      [
        'accountId',
        'payeeId',
        'categoryId',
        'parentId',
        'transferredId',
      ].includes(name) &&
      (value.length === 0 || value.length > 256)
    ) {
      throw new Error(`${label} ${name} is invalid`);
    }
  }
}

async function validateTransactionLinks(
  database: D1Database,
  transaction: Record<string, unknown>,
  changedIds: Set<string>,
): Promise<void> {
  const parentId = transaction.parentId as string | null | undefined;
  if (parentId == null || !changedIds.has(parentId)) {
    await validateReference(
      database,
      'budget_transactions',
      parentId,
      'Transaction parent',
    );
  }
  const transferredId = transaction.transferredId as string | null | undefined;
  if (transferredId == null || !changedIds.has(transferredId)) {
    await validateReference(
      database,
      'budget_transactions',
      transferredId,
      'Transaction transfer counterpart',
    );
  }
}

async function validateEntityChanges(
  database: D1Database,
  changes: BudgetEntityChanges,
): Promise<void> {
  for (const { table, rows } of entityTables(changes)) {
    for (const row of rows.added ?? []) {
      await validateEntityRow(database, table, row, false);
    }
    for (const row of rows.updated ?? []) {
      await validateEntityRow(database, table, row, true);
    }
    for (const row of rows.deleted ?? []) {
      const existing = await validateReference(
        database,
        entityTableName(table),
        row.id,
        `${table} entity`,
        false,
      );
      if (table === 'payees' && existing.transfer_acct !== null) {
        throw new Error('Transfer payees cannot be deleted');
      }
      if (row.transferId !== undefined && row.transferId !== null) {
        await validateReference(
          database,
          table === 'categoryGroups'
            ? 'budget_categories'
            : 'budget_categories',
          row.transferId,
          'Transfer category',
        );
        if (table === 'categories') {
          await validateCategoryTransfer(database, row.id, row.transferId);
        } else if (table === 'categoryGroups') {
          const categoryIds = await idsInCategoryGroup(database, row.id);
          await validateCategoryTransfers(
            database,
            categoryIds,
            row.transferId,
          );
        }
      }
    }
  }

  for (const move of changes.accountMoves ?? []) {
    await validateMove(database, 'budget_accounts', move.id, move.targetId);
  }
  for (const move of changes.categoryMoves ?? []) {
    await validateMove(database, 'budget_categories', move.id, move.targetId);
    await validateReference(
      database,
      'budget_category_groups',
      move.groupId,
      'Category group',
    );
  }
  for (const move of changes.categoryGroupMoves ?? []) {
    await validateMove(
      database,
      'budget_category_groups',
      move.id,
      move.targetId,
    );
  }
  for (const merge of changes.payeeMerges ?? []) {
    if (!Array.isArray(merge.mergeIds)) {
      throw new Error('Payee merge sources must be an array');
    }
    const target = await validateReference(
      database,
      'budget_payees',
      merge.targetId,
      'Payee merge target',
    );
    if (target.transfer_acct !== null) {
      throw new Error('Transfer payees cannot be merge targets');
    }
    for (const id of merge.mergeIds) {
      if (typeof id !== 'string') {
        throw new Error('Payee merge source must be an id');
      }
      if (id === merge.targetId) {
        throw new Error('Payee merge target cannot be merged into itself');
      }
      const payee = await validateReference(
        database,
        'budget_payees',
        id,
        'Payee merge source',
      );
      if (payee.transfer_acct !== null) {
        throw new Error('Transfer payees cannot be merged');
      }
    }
  }
  for (const close of changes.accountCloses ?? []) {
    await validateReference(
      database,
      'budget_accounts',
      close.id,
      'Account close',
    );
    if (
      close.transferAccountId !== undefined &&
      close.transferAccountId !== null
    ) {
      if (close.transferAccountId === close.id) {
        throw new Error('Transfer account cannot be the account being closed');
      }
      await validateReference(
        database,
        'budget_accounts',
        close.transferAccountId,
        'Transfer account',
      );
    }
    await validateReference(
      database,
      'budget_categories',
      close.categoryId,
      'Closing category',
    );
  }
}

async function validateEntityRow(
  database: D1Database,
  table: EntityTable,
  row: EntityChangeRow,
  update: boolean,
): Promise<void> {
  // SAFETY: entity rows are runtime JSON validated field by field below.
  const source = row as unknown as Record<string, unknown>;
  const id = source.id;
  requireId(id, 'Entity id');
  const allowed = allowedEntityFields(table);
  for (const key of Object.keys(source)) {
    if (!allowed.has(key)) {
      throw new Error(`Unsupported ${table} field: ${key}`);
    }
  }
  if (update) {
    await validateReference(
      database,
      entityTableName(table),
      id as string,
      'Entity',
      false,
    );
  }
  validateEntityFieldTypes(table, source, update);
  if (table === 'categories') {
    if (!update && typeof source.categoryGroupId !== 'string') {
      throw new Error('Category group is required');
    }
    if (
      source.categoryGroupId !== undefined &&
      source.categoryGroupId !== null
    ) {
      const group = await validateReference(
        database,
        'budget_category_groups',
        source.categoryGroupId as string,
        'Category group',
      );
      if (
        typeof source.isIncome === 'boolean' &&
        (group.is_income === 1) !== source.isIncome
      ) {
        throw new Error('Category type must match its group');
      }
    }
  }
  if (
    table === 'accounts' &&
    source.accountGroupId !== undefined &&
    source.accountGroupId !== null
  ) {
    if (
      typeof source.accountGroupId !== 'string' ||
      source.accountGroupId.length > 256
    ) {
      throw new Error('Account group is invalid');
    }
    const group = await database
      .prepare(
        `SELECT 1 FROM budget_records
         WHERE table_name = 'account_groups' AND record_key = ?
           AND COALESCE(json_extract(row_json, '$.tombstone'), 0) = 0`,
      )
      .bind(source.accountGroupId)
      .first();
    if (group === null) throw new Error('Account group not found');
  }
  if (table === 'payees') {
    if (!update && typeof source.name !== 'string') {
      throw new Error('Payee name is required');
    }
    if (
      source.transferAccountId !== undefined &&
      source.transferAccountId !== null
    ) {
      await validateReference(
        database,
        'budget_accounts',
        source.transferAccountId as string,
        'Transfer account',
      );
    }
    if (source.category !== undefined && source.category !== null) {
      await validateReference(
        database,
        'budget_categories',
        source.category as string,
        'Payee category',
      );
    }
  }
}

function requireId(value: unknown, label: string): asserts value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 256) {
    throw new Error(`${label} is required`);
  }
}

function allowedEntityFields(table: EntityTable): Set<string> {
  const common = ['id', 'name', 'tombstone'];
  if (table === 'accounts') {
    return new Set([
      ...common,
      'accountId',
      'balanceCurrent',
      'balanceAvailable',
      'balanceLimit',
      'mask',
      'officialName',
      'type',
      'subtype',
      'bank',
      'sortOrder',
      'offbudget',
      'closed',
      'accountSyncSource',
      'lastReconciled',
      'lastSync',
      'bankSyncStatus',
      'accountGroupId',
    ]);
  }
  if (table === 'categoryGroups') {
    return new Set([...common, 'isIncome', 'sortOrder', 'hidden']);
  }
  if (table === 'categories') {
    return new Set([
      ...common,
      'isIncome',
      'categoryGroupId',
      'sortOrder',
      'hidden',
      'goalDef',
      'cleanupDef',
      'templateSettings',
    ]);
  }
  return new Set([
    ...common,
    'transferAccountId',
    'favorite',
    'learnCategories',
    'category',
  ]);
}

function validateEntityFieldTypes(
  table: EntityTable,
  source: Record<string, unknown>,
  update: boolean,
): void {
  const checkString = (key: string, nullable = true) => {
    const value = source[key];
    if (value === undefined) return;
    if (value === null && nullable) return;
    if (typeof value !== 'string') {
      throw new Error(
        `${table} ${key} must be a string${nullable ? ' or null' : ''}`,
      );
    }
  };
  const checkBoolean = (key: string) => {
    const value = source[key];
    if (value !== undefined && typeof value !== 'boolean') {
      throw new Error(`${table} ${key} must be a boolean`);
    }
  };
  const checkNumber = (key: string, nullable = true) => {
    const value = source[key];
    if (value === undefined) return;
    if (value === null && nullable) return;
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw new Error(
        `${table} ${key} must be a finite number${nullable ? ' or null' : ''}`,
      );
    }
  };
  checkString('name', false);
  if (!update && table !== 'categories' && table !== 'payees') {
    if (typeof source.name !== 'string') {
      throw new Error(`${table} name is required`);
    }
  }
  if (table === 'accounts') {
    checkBoolean('offbudget');
    checkBoolean('closed');
    checkBoolean('tombstone');
    checkNumber('sortOrder');
    checkNumber('balanceCurrent');
    checkNumber('balanceAvailable');
    checkNumber('balanceLimit');
    for (const key of [
      'accountId',
      'mask',
      'officialName',
      'type',
      'subtype',
      'bank',
      'accountSyncSource',
      'lastReconciled',
      'lastSync',
      'bankSyncStatus',
      'accountGroupId',
    ]) {
      checkString(key);
    }
  } else if (table === 'categoryGroups') {
    checkBoolean('isIncome');
    checkBoolean('hidden');
    checkBoolean('tombstone');
    checkNumber('sortOrder');
  } else if (table === 'categories') {
    checkBoolean('isIncome');
    checkBoolean('hidden');
    checkBoolean('tombstone');
    checkNumber('sortOrder');
    for (const key of [
      'categoryGroupId',
      'goalDef',
      'cleanupDef',
      'templateSettings',
    ]) {
      checkString(key);
    }
  } else {
    checkBoolean('favorite');
    checkBoolean('learnCategories');
    checkBoolean('tombstone');
    checkString('transferAccountId');
    checkString('category');
  }
}

async function validateCategoryTransfer(
  database: D1Database,
  sourceId: string,
  targetId: string,
): Promise<void> {
  await validateCategoryTransfers(database, [sourceId], targetId);
}

async function validateCategoryTransfers(
  database: D1Database,
  sourceIds: string[],
  targetId: string,
): Promise<void> {
  const ids = JSON.stringify([...new Set([...sourceIds, targetId])]);
  const rows = await database
    .prepare(
      `SELECT id, is_income FROM budget_categories
       WHERE id IN (SELECT value FROM json_each(?))`,
    )
    .bind(ids)
    .all<{ id: string; is_income: number }>();
  const target = rows.results.find(row => row.id === targetId);
  if (
    target &&
    rows.results.some(
      row => row.id !== targetId && row.is_income !== target.is_income,
    )
  ) {
    throw new Error('Cannot transfer between income and expense categories');
  }
}

async function validateMove(
  database: D1Database,
  table: EntityTableName,
  id: string,
  targetId: string | null,
): Promise<void> {
  await validateReference(database, table, id, 'Move source', false);
  if (targetId !== null) {
    await validateReference(database, table, targetId, 'Move target', false);
  }
  if (id === targetId) {
    throw new Error('Move source and target cannot be the same');
  }
}

type EntityTableName =
  | 'budget_accounts'
  | 'budget_category_groups'
  | 'budget_categories'
  | 'budget_payees';

async function validateReference(
  database: D1Database,
  table: EntityTableName | 'budget_transactions',
  id: string | null | undefined,
  label: string,
  requireLive = true,
): Promise<Record<string, unknown>> {
  if (id === null || id === undefined) {
    return {};
  }
  let row: Record<string, unknown> | null;
  if (table === 'budget_accounts') {
    row = await database
      .prepare('SELECT * FROM budget_accounts WHERE id = ?')
      .bind(id)
      .first<Record<string, unknown>>();
  } else if (table === 'budget_category_groups') {
    row = await database
      .prepare('SELECT * FROM budget_category_groups WHERE id = ?')
      .bind(id)
      .first<Record<string, unknown>>();
  } else if (table === 'budget_categories') {
    row = await database
      .prepare('SELECT * FROM budget_categories WHERE id = ?')
      .bind(id)
      .first<Record<string, unknown>>();
  } else if (table === 'budget_payees') {
    row = await database
      .prepare('SELECT * FROM budget_payees WHERE id = ?')
      .bind(id)
      .first<Record<string, unknown>>();
  } else {
    row = await database
      .prepare('SELECT * FROM budget_transactions WHERE id = ?')
      .bind(id)
      .first<Record<string, unknown>>();
  }
  if (row === null) {
    throw new Error(`${label} not found: ${id}`);
  }
  if (requireLive && row.tombstone === 1) {
    throw new Error(`${label} is tombstoned: ${id}`);
  }
  return row;
}

async function addPayeeMergeStatements(
  database: D1Database,
  statements: D1PreparedStatement[],
  merge: NonNullable<BudgetEntityChanges['payeeMerges']>[number],
): Promise<void> {
  if (merge.mergeIds.length === 0) return;
  const mergeIds = [...new Set(merge.mergeIds)];
  const mergeSet = new Set(mergeIds);
  const mergeJson = JSON.stringify(mergeIds);
  statements.push(
    database
      .prepare(
        `UPDATE budget_transactions SET payee_id = ?
         WHERE payee_id IN (SELECT value FROM json_each(?))`,
      )
      .bind(merge.targetId, mergeJson),
    database
      .prepare(
        `UPDATE budget_payees SET tombstone = 1
         WHERE id IN (SELECT value FROM json_each(?))`,
      )
      .bind(mergeJson),
  );

  const { results } = await database
    .prepare(
      `SELECT record_key, row_json FROM budget_records
       WHERE table_name = 'payee_mapping'`,
    )
    .all<{ record_key: string; row_json: string }>();
  const covered = new Set<string>();
  for (const record of results) {
    let row: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(record.row_json);
      if (
        parsed === null ||
        typeof parsed !== 'object' ||
        Array.isArray(parsed)
      ) {
        continue;
      }
      row = parsed as Record<string, unknown>;
    } catch {
      continue;
    }
    const targetField =
      typeof row.targetId === 'string'
        ? 'targetId'
        : typeof row.target_id === 'string'
          ? 'target_id'
          : 'targetId';
    const rowId = typeof row.id === 'string' ? row.id : null;
    const recordKeyIsSource = mergeSet.has(record.record_key);
    const rowIdIsSource = rowId !== null && mergeSet.has(rowId);
    const targetIsSource =
      typeof row[targetField] === 'string' &&
      mergeSet.has(row[targetField] as string);
    if (!recordKeyIsSource && !rowIdIsSource && !targetIsSource) continue;
    row[targetField] = merge.targetId;
    if (
      rowId !== null &&
      rowId !== merge.targetId &&
      (rowIdIsSource || targetIsSource)
    ) {
      row.targetId = merge.targetId;
    }
    statements.push(
      database
        .prepare(
          `UPDATE budget_records SET row_json = ?
           WHERE table_name = 'payee_mapping' AND record_key = ?`,
        )
        .bind(JSON.stringify(row), record.record_key),
    );
    covered.add(record.record_key);
    if (rowId !== null && (rowIdIsSource || recordKeyIsSource)) {
      covered.add(rowId);
    }
  }
  for (const sourceId of mergeIds) {
    if (covered.has(sourceId)) continue;
    statements.push(
      database
        .prepare(
          `INSERT OR REPLACE INTO budget_records
           (table_name, record_key, row_json) VALUES ('payee_mapping', ?, ?)`,
        )
        .bind(
          sourceId,
          JSON.stringify({ id: sourceId, targetId: merge.targetId }),
        ),
    );
  }
}

async function addAccountCloseStatements(
  database: D1Database,
  statements: D1PreparedStatement[],
  close: NonNullable<BudgetEntityChanges['accountCloses']>[number],
): Promise<void> {
  const stats = await database
    .prepare(
      `SELECT a.closed AS closed,
         (SELECT COUNT(*) FROM budget_transactions
          WHERE account_id = a.id AND tombstone = 0) AS count,
         (SELECT COALESCE(SUM(CASE WHEN is_child = 0 AND pending = 0 THEN amount ELSE 0 END), 0)
          FROM budget_transactions
          WHERE account_id = a.id AND tombstone = 0) AS balance
       FROM budget_accounts a
       WHERE a.id = ? AND a.tombstone = 0`,
    )
    .bind(close.id)
    .first<{ closed: number; count: number; balance: number }>();
  if (!stats || stats.closed === 1) {
    // Closing is idempotent in the legacy server.
    return;
  }
  const count = stats.count;
  const accountBalance = stats.balance;

  if (close.forced) {
    statements.push(
      database
        .prepare(
          `UPDATE budget_transactions
           SET payee_id = NULL, transferred_id = NULL
           WHERE id IN (
             SELECT transferred_id FROM budget_transactions
             WHERE account_id = ? AND tombstone = 0 AND transferred_id IS NOT NULL
           )`,
        )
        .bind(close.id),
      database
        .prepare(
          `UPDATE budget_transactions
           SET tombstone = 1, payee_id = NULL, transferred_id = NULL
           WHERE account_id = ? AND tombstone = 0`,
        )
        .bind(close.id),
      database
        .prepare(
          `UPDATE budget_accounts SET closed = 1, tombstone = 1,
             account_id = NULL, bank = NULL, balance_current = NULL,
             balance_available = NULL, balance_limit = NULL,
             account_sync_source = NULL, bank_sync_status = NULL
           WHERE id = ?`,
        )
        .bind(close.id),
      database
        .prepare(
          'UPDATE budget_payees SET tombstone = 1 WHERE transfer_acct = ?',
        )
        .bind(close.id),
    );
    return;
  }

  if (count === 0) {
    statements.push(
      database
        .prepare(
          `UPDATE budget_accounts SET closed = 1, tombstone = 1,
             account_id = NULL, bank = NULL, balance_current = NULL,
             balance_available = NULL, balance_limit = NULL,
             account_sync_source = NULL, bank_sync_status = NULL
           WHERE id = ?`,
        )
        .bind(close.id),
      database
        .prepare(
          'UPDATE budget_payees SET tombstone = 1 WHERE transfer_acct = ?',
        )
        .bind(close.id),
    );
    return;
  }

  if (accountBalance !== 0 && close.transferAccountId == null) {
    throw new Error(
      'Account close requires transferAccountId when the balance is non-zero',
    );
  }
  statements.push(
    database
      .prepare(
        `UPDATE budget_accounts SET closed = 1,
           account_id = NULL, bank = NULL, balance_current = NULL,
           balance_available = NULL, balance_limit = NULL,
           account_sync_source = NULL, bank_sync_status = NULL
         WHERE id = ?`,
      )
      .bind(close.id),
  );
  if (accountBalance === 0 || close.transferAccountId == null) {
    return;
  }

  const transferAccount = await database
    .prepare('SELECT closed, tombstone FROM budget_accounts WHERE id = ?')
    .bind(close.transferAccountId)
    .first<{ closed: number; tombstone: number }>();
  if (
    transferAccount === null ||
    transferAccount.closed === 1 ||
    transferAccount.tombstone === 1
  ) {
    throw new Error(
      `Transfer account with account ID ${close.transferAccountId} is not open`,
    );
  }
  const transferPayee = await database
    .prepare(
      'SELECT id FROM budget_payees WHERE transfer_acct = ? AND tombstone = 0',
    )
    .bind(close.transferAccountId)
    .first<{ id: string }>();
  if (transferPayee === null) {
    throw new Error(
      `Transfer payee with account ID ${close.transferAccountId} not found`,
    );
  }
  const sourceTransferPayee = await database
    .prepare(
      'SELECT id FROM budget_payees WHERE transfer_acct = ? AND tombstone = 0',
    )
    .bind(close.id)
    .first<{ id: string }>();
  const closingTransactionId = crypto.randomUUID();
  const transferTransactionId = crypto.randomUUID();
  statements.push(
    database
      .prepare(
        `INSERT INTO budget_transactions
         (id, account_id, payee_id, category_id, amount, description, notes, date,
          transferred_id, starting_balance_flag, is_parent, is_child, tombstone,
          cleared, pending, reconciled)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 0, 0, 1, 0, 0)`,
      )
      .bind(
        closingTransactionId,
        close.id,
        transferPayee.id,
        close.categoryId ?? null,
        -accountBalance,
        null,
        'Closing account',
        currentDate(),
        transferTransactionId,
      ),
    database
      .prepare(
        `INSERT INTO budget_transactions
         (id, account_id, payee_id, amount, description, notes, date,
          starting_balance_flag, transferred_id, is_parent, is_child, tombstone,
          cleared, pending, reconciled)
         VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, 0, 0, 0, 1, 0, 0)`,
      )
      .bind(
        transferTransactionId,
        close.transferAccountId,
        sourceTransferPayee?.id ?? null,
        accountBalance,
        null,
        'Closing account',
        currentDate(),
        closingTransactionId,
      ),
  );
}

function currentDate(): number {
  return Number(new Date().toISOString().slice(0, 10).replaceAll('-', ''));
}

async function idsInCategoryGroup(
  database: D1Database,
  groupId: string,
): Promise<string[]> {
  const { results } = await database
    .prepare(
      'SELECT id FROM budget_categories WHERE category_group_id = ? AND tombstone = 0',
    )
    .bind(groupId)
    .all<{ id: string }>();
  return results.map(row => row.id);
}

async function remapRecordReferences(
  database: D1Database,
  statements: D1PreparedStatement[],
  tableName: AdditionalBudgetTable,
  fields: string[],
  sourceIds: string[],
  targetId: string,
): Promise<void> {
  if (sourceIds.length === 0) return;
  const { results } = await database
    .prepare(
      'SELECT record_key, row_json FROM budget_records WHERE table_name = ?',
    )
    .bind(tableName)
    .all<{ record_key: string; row_json: string }>();
  for (const record of results) {
    const row = JSON.parse(record.row_json) as Record<string, unknown>;
    let changed = false;
    for (const field of fields) {
      if (typeof row[field] === 'string' && sourceIds.includes(row[field])) {
        row[field] = targetId;
        changed = true;
      }
    }
    if (changed) {
      statements.push(
        database
          .prepare(
            `UPDATE budget_records SET row_json = ?
             WHERE table_name = ? AND record_key = ?`,
          )
          .bind(JSON.stringify(row), tableName, record.record_key),
      );
    }
  }
}

const SORT_INCREMENT = 16384;

type SortRow = { id: string; sort_order: number };

function shoveSortOrders(
  items: SortRow[],
  targetId: string | null = null,
  sortIncrement = SORT_INCREMENT,
): { updates: Array<{ id: string; sort_order: number }>; sort_order: number } {
  const to = items.findIndex(item => item.id === targetId);
  const target = items[to];
  const before = items[to - 1];
  const updates: Array<{ id: string; sort_order: number }> = [];
  if (!targetId || to === -1) {
    const order =
      items.length > 0
        ? items[items.length - 1].sort_order + sortIncrement
        : sortIncrement;
    return { updates, sort_order: order };
  }
  if (target.sort_order - (before ? before.sort_order : 0) <= 2) {
    let next = to;
    let order = Math.floor(items[next].sort_order) + sortIncrement;
    while (next < items.length) {
      if (order <= items[next].sort_order) break;
      updates.push({ id: items[next].id, sort_order: order });
      next++;
      order += sortIncrement;
    }
  }
  const below = items[to - 1];
  const above = items[to];
  const sortOrder = !below
    ? above.sort_order / 2
    : below.sort_order + sortIncrement;
  return {
    updates,
    sort_order:
      below && above ? (below.sort_order + above.sort_order) / 2 : sortOrder,
  };
}

async function addMoveStatements(
  database: D1Database,
  statements: D1PreparedStatement[],
  table: 'budget_accounts' | 'budget_categories' | 'budget_category_groups',
  move: { id: string; targetId: string | null },
  options: { groupId?: string } = {},
): Promise<void> {
  let result: { results: SortRow[] };
  if (table === 'budget_accounts') {
    const account = await database
      .prepare(
        'SELECT closed, offbudget FROM budget_accounts WHERE id = ? AND tombstone = 0',
      )
      .bind(move.id)
      .first<{ closed: number; offbudget: number }>();
    if (account === null) {
      throw new Error(`Account not found: ${move.id}`);
    }
    result =
      account.closed === 1
        ? await database
            .prepare(
              `SELECT id, COALESCE(sort_order, 0) AS sort_order
             FROM budget_accounts WHERE closed = 1 AND tombstone = 0
             ORDER BY sort_order, name, id`,
            )
            .all<SortRow>()
        : await database
            .prepare(
              `SELECT id, COALESCE(sort_order, 0) AS sort_order
             FROM budget_accounts WHERE closed = 0 AND tombstone = 0 AND offbudget = ?
             ORDER BY sort_order, name, id`,
            )
            .bind(account.offbudget)
            .all<SortRow>();
  } else if (table === 'budget_categories') {
    if (options.groupId === undefined) {
      throw new Error('Category move requires a destination group');
    }
    result = await database
      .prepare(
        `SELECT id, COALESCE(sort_order, 0) AS sort_order
         FROM budget_categories WHERE category_group_id = ? AND tombstone = 0
         ORDER BY sort_order, id`,
      )
      .bind(options.groupId)
      .all<SortRow>();
  } else {
    result = await database
      .prepare(
        `SELECT id, COALESCE(sort_order, 0) AS sort_order
         FROM budget_category_groups WHERE tombstone = 0
         ORDER BY sort_order, id`,
      )
      .all<SortRow>();
  }
  const { updates, sort_order } = shoveSortOrders(
    result.results,
    move.targetId,
  );
  for (const update of updates) {
    if (table === 'budget_accounts') {
      statements.push(
        database
          .prepare('UPDATE budget_accounts SET sort_order = ? WHERE id = ?')
          .bind(update.sort_order, update.id),
      );
    } else if (table === 'budget_categories') {
      statements.push(
        database
          .prepare('UPDATE budget_categories SET sort_order = ? WHERE id = ?')
          .bind(update.sort_order, update.id),
      );
    } else {
      statements.push(
        database
          .prepare(
            'UPDATE budget_category_groups SET sort_order = ? WHERE id = ?',
          )
          .bind(update.sort_order, update.id),
      );
    }
  }
  if (table === 'budget_categories' && options.groupId !== undefined) {
    statements.push(
      database
        .prepare(
          'UPDATE budget_categories SET category_group_id = ?, sort_order = ? WHERE id = ?',
        )
        .bind(options.groupId, sort_order, move.id),
    );
  } else if (table === 'budget_accounts') {
    statements.push(
      database
        .prepare('UPDATE budget_accounts SET sort_order = ? WHERE id = ?')
        .bind(sort_order, move.id),
    );
  } else if (table === 'budget_categories') {
    statements.push(
      database
        .prepare('UPDATE budget_categories SET sort_order = ? WHERE id = ?')
        .bind(sort_order, move.id),
    );
  } else {
    statements.push(
      database
        .prepare(
          'UPDATE budget_category_groups SET sort_order = ? WHERE id = ?',
        )
        .bind(sort_order, move.id),
    );
  }
}

function deleteEntityStatements(
  database: D1Database,
  table: EntityTable,
  id: string,
  _transferId: string | null | undefined,
): D1PreparedStatement[] {
  if (table === 'accounts') {
    return [
      database
        .prepare(
          'UPDATE budget_accounts SET tombstone = 1, closed = 1 WHERE id = ?',
        )
        .bind(id),
    ];
  }
  if (table === 'categoryGroups') {
    return [
      database
        .prepare(
          `UPDATE budget_categories SET tombstone = 1
           WHERE category_group_id = ?`,
        )
        .bind(id),
      database
        .prepare('UPDATE budget_category_groups SET tombstone = 1 WHERE id = ?')
        .bind(id),
    ];
  }
  if (table === 'categories') {
    return [
      database
        .prepare('UPDATE budget_categories SET tombstone = 1 WHERE id = ?')
        .bind(id),
    ];
  }
  return [
    database
      .prepare('UPDATE budget_payees SET tombstone = 1 WHERE id = ?')
      .bind(id),
  ];
}

function entityInsertStatement(
  database: D1Database,
  table: EntityTable,
  row: EntityRow,
): D1PreparedStatement {
  if (table === 'accounts') {
    const account = row as BudgetAccountImport;
    return database
      .prepare(
        `INSERT OR REPLACE INTO budget_accounts
          (id, name, account_id, balance_current, balance_available, balance_limit,
           mask, official_name, type, subtype, bank, sort_order, offbudget,
           closed, tombstone, account_sync_source, last_reconciled, last_sync,
           bank_sync_status, account_group_id)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        account.id,
        account.name,
        account.accountId,
        account.balanceCurrent,
        account.balanceAvailable,
        account.balanceLimit,
        account.mask,
        account.officialName,
        account.type,
        account.subtype,
        account.bank,
        account.sortOrder,
        account.offbudget ? 1 : 0,
        account.closed ? 1 : 0,
        account.tombstone ? 1 : 0,
        account.accountSyncSource ?? null,
        account.lastReconciled ?? null,
        account.lastSync ?? null,
        account.bankSyncStatus ?? null,
        account.accountGroupId ?? null,
      );
  }
  if (table === 'categoryGroups') {
    const group = row as BudgetCategoryGroupImport;
    return database
      .prepare(
        `INSERT OR REPLACE INTO budget_category_groups
          (id, name, is_income, sort_order, tombstone, hidden)
          VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        group.id,
        group.name,
        group.isIncome ? 1 : 0,
        group.sortOrder,
        group.tombstone ? 1 : 0,
        group.hidden ? 1 : 0,
      );
  }
  if (table === 'categories') {
    const category = row as BudgetCategoryImport;
    return database
      .prepare(
        `INSERT OR REPLACE INTO budget_categories
          (id, name, is_income, category_group_id, sort_order, tombstone,
           hidden, goal_def, cleanup_def, template_settings)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        category.id,
        category.name,
        category.isIncome ? 1 : 0,
        category.categoryGroupId,
        category.sortOrder,
        category.tombstone ? 1 : 0,
        category.hidden ? 1 : 0,
        category.goalDef ?? null,
        category.cleanupDef ?? null,
        category.templateSettings ?? null,
      );
  }
  const payee = row as BudgetPayeeImport;
  return database
    .prepare(
      `INSERT OR REPLACE INTO budget_payees
        (id, name, transfer_acct, favorite, learn_categories, tombstone, category)
        VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      payee.id,
      payee.name,
      payee.transferAccountId,
      payee.favorite ? 1 : 0,
      payee.learnCategories ? 1 : 0,
      payee.tombstone ? 1 : 0,
      payee.category ?? null,
    );
}

function entityUpdateStatement(
  database: D1Database,
  table: EntityTable,
  row: AccountUpdate | CategoryGroupUpdate | CategoryUpdate | PayeeUpdate,
): D1PreparedStatement {
  // SAFETY: entity update objects use the same validated runtime shape as inserts.
  const source = row as unknown as Record<string, unknown>;
  const valueFor = (value: unknown): string | number | null =>
    value === undefined || value === null
      ? null
      : typeof value === 'boolean'
        ? value
          ? 1
          : 0
        : (value as string | number);
  const defined = (key: string) => (source[key] === undefined ? 0 : 1);
  if (table === 'accounts') {
    const keys = [
      'name',
      'offbudget',
      'closed',
      'sortOrder',
      'tombstone',
      'accountSyncSource',
      'lastReconciled',
      'lastSync',
      'bankSyncStatus',
      'accountGroupId',
    ] as const;
    if (keys.every(key => source[key] === undefined)) {
      throw new Error('Entity update cannot be empty');
    }
    const values = keys.flatMap(key => [defined(key), valueFor(source[key])]);
    return database
      .prepare(
        `UPDATE budget_accounts SET
           name = CASE WHEN ? THEN ? ELSE name END,
           offbudget = CASE WHEN ? THEN ? ELSE offbudget END,
           closed = CASE WHEN ? THEN ? ELSE closed END,
           sort_order = CASE WHEN ? THEN ? ELSE sort_order END,
           tombstone = CASE WHEN ? THEN ? ELSE tombstone END,
           account_sync_source = CASE WHEN ? THEN ? ELSE account_sync_source END,
           last_reconciled = CASE WHEN ? THEN ? ELSE last_reconciled END,
           last_sync = CASE WHEN ? THEN ? ELSE last_sync END,
           bank_sync_status = CASE WHEN ? THEN ? ELSE bank_sync_status END,
           account_group_id = CASE WHEN ? THEN ? ELSE account_group_id END
         WHERE id = ?`,
      )
      .bind(...values, source.id);
  }
  if (table === 'categoryGroups') {
    const keys = [
      'name',
      'isIncome',
      'sortOrder',
      'tombstone',
      'hidden',
    ] as const;
    if (keys.every(key => source[key] === undefined)) {
      throw new Error('Entity update cannot be empty');
    }
    const values = keys.flatMap(key => [defined(key), valueFor(source[key])]);
    return database
      .prepare(
        `UPDATE budget_category_groups SET
           name = CASE WHEN ? THEN ? ELSE name END,
           is_income = CASE WHEN ? THEN ? ELSE is_income END,
           sort_order = CASE WHEN ? THEN ? ELSE sort_order END,
           tombstone = CASE WHEN ? THEN ? ELSE tombstone END,
           hidden = CASE WHEN ? THEN ? ELSE hidden END
         WHERE id = ?`,
      )
      .bind(...values, source.id);
  }
  if (table === 'categories') {
    const keys = [
      'name',
      'isIncome',
      'categoryGroupId',
      'sortOrder',
      'tombstone',
      'hidden',
      'goalDef',
      'cleanupDef',
      'templateSettings',
    ] as const;
    if (keys.every(key => source[key] === undefined)) {
      throw new Error('Entity update cannot be empty');
    }
    const values = keys.flatMap(key => [defined(key), valueFor(source[key])]);
    return database
      .prepare(
        `UPDATE budget_categories SET
           name = CASE WHEN ? THEN ? ELSE name END,
           is_income = CASE WHEN ? THEN ? ELSE is_income END,
           category_group_id = CASE WHEN ? THEN ? ELSE category_group_id END,
           sort_order = CASE WHEN ? THEN ? ELSE sort_order END,
           tombstone = CASE WHEN ? THEN ? ELSE tombstone END,
           hidden = CASE WHEN ? THEN ? ELSE hidden END,
           goal_def = CASE WHEN ? THEN ? ELSE goal_def END,
           cleanup_def = CASE WHEN ? THEN ? ELSE cleanup_def END,
           template_settings = CASE WHEN ? THEN ? ELSE template_settings END
         WHERE id = ?`,
      )
      .bind(...values, source.id);
  }
  const keys = [
    'name',
    'transferAccountId',
    'favorite',
    'learnCategories',
    'tombstone',
    'category',
  ] as const;
  if (keys.every(key => source[key] === undefined)) {
    throw new Error('Entity update cannot be empty');
  }
  const values = keys.flatMap(key => [defined(key), valueFor(source[key])]);
  return database
    .prepare(
      `UPDATE budget_payees SET
         name = CASE WHEN ? THEN ? ELSE name END,
         transfer_acct = CASE WHEN ? THEN ? ELSE transfer_acct END,
         favorite = CASE WHEN ? THEN ? ELSE favorite END,
         learn_categories = CASE WHEN ? THEN ? ELSE learn_categories END,
         tombstone = CASE WHEN ? THEN ? ELSE tombstone END,
         category = CASE WHEN ? THEN ? ELSE category END
       WHERE id = ?`,
    )
    .bind(...values, source.id);
}

function entityTableName(table: EntityTable): EntityTableName {
  const names: Record<EntityTable, EntityTableName> = {
    accounts: 'budget_accounts',
    categoryGroups: 'budget_category_groups',
    categories: 'budget_categories',
    payees: 'budget_payees',
  };
  return names[table];
}

function importStatement(
  database: D1Database,
  table: string,
  sourceTable: BudgetImportTable,
  row:
    | BudgetAccountImport
    | BudgetCategoryGroupImport
    | BudgetCategoryImport
    | BudgetPayeeImport
    | BudgetTransactionImport
    | BudgetRecord,
  importId: string,
): D1PreparedStatement {
  if (table === 'budget_import_records') {
    const record = row as BudgetRecord;
    return database
      .prepare(
        `INSERT OR REPLACE INTO budget_import_records
         (import_id, table_name, record_key, row_json) VALUES (?, ?, ?, ?)`,
      )
      .bind(importId, sourceTable, recordKey(record), JSON.stringify(record));
  }

  if (table.endsWith('accounts')) {
    const account = row as BudgetAccountImport;
    return database
      .prepare(
        `INSERT OR REPLACE INTO budget_import_accounts (
           import_id, id, name, account_id, balance_current, balance_available,
           balance_limit, mask, official_name, type, subtype, bank, sort_order,
           offbudget, closed, tombstone, account_sync_source, last_reconciled,
           last_sync, bank_sync_status, account_group_id
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        importId,
        account.id,
        account.name,
        account.accountId,
        account.balanceCurrent,
        account.balanceAvailable,
        account.balanceLimit,
        account.mask,
        account.officialName,
        account.type,
        account.subtype,
        account.bank,
        account.sortOrder,
        account.offbudget ? 1 : 0,
        account.closed ? 1 : 0,
        account.tombstone ? 1 : 0,
        account.accountSyncSource ?? null,
        account.lastReconciled ?? null,
        account.lastSync ?? null,
        account.bankSyncStatus ?? null,
        account.accountGroupId ?? null,
      );
  }

  if (table.endsWith('category_groups')) {
    const group = row as BudgetCategoryGroupImport;
    return database
      .prepare(
        `INSERT OR REPLACE INTO budget_import_category_groups
         (import_id, id, name, is_income, sort_order, tombstone, hidden)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        importId,
        group.id,
        group.name,
        group.isIncome ? 1 : 0,
        group.sortOrder,
        group.tombstone ? 1 : 0,
        group.hidden ? 1 : 0,
      );
  }

  if (table.endsWith('categories')) {
    const category = row as BudgetCategoryImport;
    return database
      .prepare(
        `INSERT OR REPLACE INTO budget_import_categories
         (import_id, id, name, is_income, category_group_id, sort_order,
          tombstone, hidden, goal_def, cleanup_def, template_settings)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        importId,
        category.id,
        category.name,
        category.isIncome ? 1 : 0,
        category.categoryGroupId,
        category.sortOrder,
        category.tombstone ? 1 : 0,
        category.hidden ? 1 : 0,
        category.goalDef ?? null,
        category.cleanupDef ?? null,
        category.templateSettings ?? null,
      );
  }

  if (table.endsWith('payees')) {
    const payee = row as BudgetPayeeImport;
    return database
      .prepare(
        `INSERT OR REPLACE INTO budget_import_payees
         (import_id, id, name, transfer_acct, favorite, learn_categories,
          tombstone, category)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        importId,
        payee.id,
        payee.name,
        payee.transferAccountId,
        payee.favorite ? 1 : 0,
        payee.learnCategories ? 1 : 0,
        payee.tombstone ? 1 : 0,
        payee.category ?? null,
      );
  }

  const transaction = row as BudgetTransactionImport;
  return database
    .prepare(
      `INSERT OR REPLACE INTO budget_import_transactions (
         import_id, id, account_id, payee_id, category_id, amount, description,
         notes, date, financial_id, type, location, error, imported_description,
         starting_balance_flag, transferred_id, sort_order, is_parent, is_child,
         tombstone, parent_id, cleared, pending, reconciled, schedule,
         raw_synced_data
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      importId,
      transaction.id,
      transaction.accountId,
      transaction.payeeId,
      transaction.categoryId,
      transaction.amount,
      transaction.description,
      transaction.notes,
      transaction.date,
      transaction.financialId,
      transaction.type,
      transaction.location,
      transaction.error,
      transaction.importedDescription,
      transaction.startingBalanceFlag ? 1 : 0,
      transaction.transferredId,
      transaction.sortOrder,
      transaction.isParent ? 1 : 0,
      transaction.isChild ? 1 : 0,
      transaction.tombstone ? 1 : 0,
      transaction.parentId ?? null,
      transaction.cleared === undefined ? 1 : transaction.cleared ? 1 : 0,
      transaction.pending ? 1 : 0,
      transaction.reconciled ? 1 : 0,
      transaction.schedule ?? null,
      transaction.rawSyncedData ?? null,
    );
}

function transactionStatement(
  database: D1Database,
  transaction: BudgetTransactionImport,
): D1PreparedStatement {
  return database
    .prepare(
      `INSERT OR REPLACE INTO budget_transactions (
         id, account_id, payee_id, category_id, amount, description, notes,
         date, financial_id, type, location, error, imported_description,
         starting_balance_flag, transferred_id, sort_order, is_parent, is_child,
         tombstone, parent_id, cleared, pending, reconciled, schedule,
         raw_synced_data
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      transaction.id,
      transaction.accountId,
      transaction.payeeId,
      transaction.categoryId,
      transaction.amount,
      transaction.description,
      transaction.notes,
      transaction.date,
      transaction.financialId,
      transaction.type,
      transaction.location,
      transaction.error,
      transaction.importedDescription,
      transaction.startingBalanceFlag ? 1 : 0,
      transaction.transferredId,
      transaction.sortOrder,
      transaction.isParent ? 1 : 0,
      transaction.isChild ? 1 : 0,
      transaction.tombstone ? 1 : 0,
      transaction.parentId ?? null,
      transaction.cleared === undefined ? 1 : transaction.cleared ? 1 : 0,
      transaction.pending ? 1 : 0,
      transaction.reconciled ? 1 : 0,
      transaction.schedule ?? null,
      transaction.rawSyncedData ?? null,
    );
}

function transactionUpdateStatement(
  database: D1Database,
  transaction: TransactionUpdate,
): D1PreparedStatement {
  const fields = [
    ['accountId', transaction.accountId],
    ['payeeId', transaction.payeeId],
    ['categoryId', transaction.categoryId],
    ['amount', transaction.amount],
    ['description', transaction.description],
    ['notes', transaction.notes],
    ['date', transaction.date],
    ['parentId', transaction.parentId],
    ['sortOrder', transaction.sortOrder],
    [
      'cleared',
      transaction.cleared === undefined
        ? undefined
        : transaction.cleared
          ? 1
          : 0,
    ],
    [
      'pending',
      transaction.pending === undefined
        ? undefined
        : transaction.pending
          ? 1
          : 0,
    ],
    [
      'reconciled',
      transaction.reconciled === undefined
        ? undefined
        : transaction.reconciled
          ? 1
          : 0,
    ],
    ['schedule', transaction.schedule],
    ['rawSyncedData', transaction.rawSyncedData],
    [
      'tombstone',
      transaction.tombstone === undefined
        ? undefined
        : transaction.tombstone
          ? 1
          : 0,
    ],
  ] as const;
  if (fields.every(([, value]) => value === undefined)) {
    throw new Error('Transaction update cannot be empty');
  }
  const values: (string | number | null)[] = [];
  for (const [, value] of fields) {
    values.push(
      value === undefined ? 0 : 1,
      value === undefined ? null : value,
    );
  }
  values.push(transaction.id);
  return database
    .prepare(
      `UPDATE budget_transactions SET
         account_id = CASE WHEN ? THEN ? ELSE account_id END,
         payee_id = CASE WHEN ? THEN ? ELSE payee_id END,
         category_id = CASE WHEN ? THEN ? ELSE category_id END,
         amount = CASE WHEN ? THEN ? ELSE amount END,
         description = CASE WHEN ? THEN ? ELSE description END,
         notes = CASE WHEN ? THEN ? ELSE notes END,
         date = CASE WHEN ? THEN ? ELSE date END,
         parent_id = CASE WHEN ? THEN ? ELSE parent_id END,
         sort_order = CASE WHEN ? THEN ? ELSE sort_order END,
         cleared = CASE WHEN ? THEN ? ELSE cleared END,
         pending = CASE WHEN ? THEN ? ELSE pending END,
         reconciled = CASE WHEN ? THEN ? ELSE reconciled END,
         schedule = CASE WHEN ? THEN ? ELSE schedule END,
         raw_synced_data = CASE WHEN ? THEN ? ELSE raw_synced_data END,
         tombstone = CASE WHEN ? THEN ? ELSE tombstone END
       WHERE id = ?`,
    )
    .bind(...values);
}

function stagingTableFor(table: BudgetImportTable): string {
  switch (table) {
    case 'accounts':
      return 'budget_import_accounts';
    case 'category-groups':
      return 'budget_import_category_groups';
    case 'categories':
      return 'budget_import_categories';
    case 'payees':
      return 'budget_import_payees';
    case 'transactions':
      return 'budget_import_transactions';
    default:
      if (isAdditionalBudgetTable(table)) {
        return 'budget_import_records';
      }
      throw new Error('Import table is not supported');
  }
}

function isAdditionalBudgetTable(
  table: BudgetImportTable,
): table is AdditionalBudgetTable {
  return (ADDITIONAL_BUDGET_TABLES as readonly string[]).includes(table);
}

function recordKey(row: BudgetRecord): string {
  for (const key of ['id', 'schedule_id']) {
    if (typeof row[key] === 'string' && row[key].length > 0) {
      return row[key] as string;
    }
  }
  return JSON.stringify(row, Object.keys(row).sort());
}

function validatePatch(patch: TransactionPatch): void {
  if (patch.tombstone !== undefined && typeof patch.tombstone !== 'boolean') {
    throw new Error('tombstone must be a boolean');
  }
  if (
    patch.amount !== undefined &&
    (!Number.isSafeInteger(patch.amount) || typeof patch.amount !== 'number')
  ) {
    throw new Error('amount must be a safe integer');
  }
  if (
    patch.date !== undefined &&
    patch.date !== null &&
    (!Number.isSafeInteger(patch.date) || typeof patch.date !== 'number')
  ) {
    throw new Error('date must be a safe integer');
  }
  for (const [name, value] of [
    ['accountId', patch.accountId],
    ['payeeId', patch.payeeId],
    ['categoryId', patch.categoryId],
    ['description', patch.description],
    ['notes', patch.notes],
  ] as const) {
    if (value !== undefined && value !== null && typeof value !== 'string') {
      throw new Error(`${name} must be a string or null`);
    }
  }
}

function normaliseLimit(limit: number): number {
  return Number.isInteger(limit) && limit > 0 ? Math.min(limit, 500) : 100;
}

function toAccountImport(row: BudgetAccountRow): BudgetAccountImport {
  return {
    id: row.id,
    name: row.name,
    accountId: row.account_id,
    balanceCurrent: row.balance_current,
    balanceAvailable: row.balance_available,
    balanceLimit: row.balance_limit,
    mask: row.mask,
    officialName: row.official_name,
    type: row.type,
    subtype: row.subtype,
    bank: row.bank,
    sortOrder: row.sort_order,
    offbudget: row.offbudget === 1,
    closed: row.closed === 1,
    tombstone: row.tombstone === 1,
    accountSyncSource: row.account_sync_source,
    lastReconciled: row.last_reconciled,
    lastSync: row.last_sync,
    bankSyncStatus: row.bank_sync_status,
    accountGroupId: row.account_group_id,
  };
}

function toCategoryGroupImport(
  row: BudgetCategoryGroupRow,
): BudgetCategoryGroupImport {
  return {
    id: row.id,
    name: row.name,
    isIncome: row.is_income === 1,
    sortOrder: row.sort_order,
    tombstone: row.tombstone === 1,
    hidden: row.hidden === 1,
  };
}

function toCategoryImport(row: BudgetCategoryRow): BudgetCategoryImport {
  return {
    id: row.id,
    name: row.name,
    isIncome: row.is_income === 1,
    categoryGroupId: row.category_group_id,
    sortOrder: row.sort_order,
    tombstone: row.tombstone === 1,
    hidden: row.hidden === 1,
    goalDef: row.goal_def,
    cleanupDef: row.cleanup_def,
    templateSettings: row.template_settings,
  };
}

function toPayeeImport(row: BudgetPayeeRow): BudgetPayeeImport {
  return {
    id: row.id,
    name: row.name,
    transferAccountId: row.transfer_acct,
    favorite: row.favorite === 1,
    learnCategories: row.learn_categories === 1,
    tombstone: row.tombstone === 1,
    category: row.category,
  };
}

function toTransactionImport(
  row: BudgetTransactionImportRow,
): BudgetTransactionImport {
  return {
    ...toTransaction(row),
    financialId: row.financial_id,
    type: row.type,
    location: row.location,
    error: row.error,
    importedDescription: row.imported_description,
    startingBalanceFlag: row.starting_balance_flag === 1,
    transferredId: row.transferred_id,
    sortOrder: row.sort_order,
    isParent: row.is_parent === 1,
    isChild: row.is_child === 1,
    parentId: row.parent_id,
    cleared: row.cleared === 1,
    pending: row.pending === 1,
    reconciled: row.reconciled === 1,
    schedule: row.schedule,
    rawSyncedData: row.raw_synced_data,
  };
}

function recordsToTables(
  records: readonly BudgetRecordRow[],
): Partial<Record<AdditionalBudgetTable, BudgetRecord[]>> {
  const tables: Partial<Record<AdditionalBudgetTable, BudgetRecord[]>> =
    Object.fromEntries(
      ADDITIONAL_BUDGET_TABLES.map(table => [table, []]),
    ) as Partial<Record<AdditionalBudgetTable, BudgetRecord[]>>;
  for (const record of records) {
    const rows = tables[record.table_name] ?? [];
    const row = JSON.parse(record.row_json) as BudgetRecord;
    rows.push(row);
    tables[record.table_name] = rows;
  }
  return tables;
}

function toTransaction(row: TransactionRow): BudgetTransaction {
  return {
    id: row.id,
    accountId: row.account_id,
    payeeId: row.payee_id,
    categoryId: row.category_id,
    amount: row.amount,
    description: row.description,
    notes: row.notes,
    date: row.date,
    tombstone: row.tombstone === 1,
  };
}
