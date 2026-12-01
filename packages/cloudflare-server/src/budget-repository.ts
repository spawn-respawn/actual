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
    ] = await Promise.all([
      this.database
        .prepare(
          `SELECT id, name, account_id, balance_current, balance_available,
              balance_limit, mask, official_name, type, subtype, bank, sort_order, offbudget,
              closed, tombstone, account_sync_source, last_reconciled, last_sync,
              bank_sync_status, account_group_id
             FROM budget_accounts ORDER BY id`,
        )
        .all<BudgetAccountRow>(),
      this.database
        .prepare(
          `SELECT id, name, is_income, sort_order, tombstone, hidden
             FROM budget_category_groups ORDER BY sort_order, id`,
        )
        .all<BudgetCategoryGroupRow>(),
      this.database
        .prepare(
          `SELECT id, name, is_income, category_group_id, sort_order, tombstone,
              hidden, goal_def, cleanup_def, template_settings
             FROM budget_categories ORDER BY sort_order, id`,
        )
        .all<BudgetCategoryRow>(),
      this.database
        .prepare(
          `SELECT id, name, transfer_acct, favorite, learn_categories, tombstone, category
             FROM budget_payees ORDER BY name, id`,
        )
        .all<BudgetPayeeRow>(),
      this.database
        .prepare(
          `SELECT id, account_id, payee_id, category_id, amount, description, notes, date,
              financial_id, type, location, error, imported_description,
              starting_balance_flag, transferred_id, sort_order, is_parent,
              is_child, tombstone, parent_id, cleared, pending, reconciled, schedule,
              raw_synced_data
             FROM budget_transactions ORDER BY date, id`,
        )
        .all<BudgetTransactionImportRow>(),
      this.database
        .prepare(
          'SELECT table_name, record_key, row_json FROM budget_records ORDER BY table_name, record_key',
        )
        .all<BudgetRecordRow>(),
      this.database
        .prepare('SELECT revision FROM budget_revisions WHERE id = ?')
        .bind('hosted-budget')
        .first<{ revision: number }>(),
    ]);

    return {
      accounts: accounts.results.map(toAccountImport),
      categoryGroups: categoryGroups.results.map(toCategoryGroupImport),
      categories: categories.results.map(toCategoryImport),
      payees: payees.results.map(toPayeeImport),
      transactions: transactions.results.map(toTransactionImport),
      tables: recordsToTables(records.results),
      revision: revision?.revision ?? 0,
    };
  }

  async getRevision(): Promise<number> {
    const row = await this.database
      .prepare('SELECT revision FROM budget_revisions WHERE id = ?')
      .bind('hosted-budget')
      .first<{ revision: number }>();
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
      await this.database
        .prepare(
          `INSERT INTO budget_files
           (id, name, snapshot_revision, snapshot_key, snapshot_checksum)
           VALUES (?, ?, ?, ?, ?)`,
        )
        .bind('hosted-budget', 'Hosted Budget', revision, key, checksum)
        .run();
    } else {
      await this.database
        .prepare(
          `UPDATE budget_files
           SET snapshot_revision = ?, snapshot_key = ?, snapshot_checksum = ?,
             updated_at = CURRENT_TIMESTAMP
           WHERE id = ?`,
        )
        .bind(revision, key, checksum, 'hosted-budget')
        .run();
    }
    return revision;
  }

  async listTransactions(limit = 100): Promise<BudgetTransaction[]> {
    const { results } = await this.database
      .prepare(
        `SELECT id, account_id, payee_id, category_id, amount, description, notes, date, tombstone
         FROM budget_transactions
         ORDER BY date DESC, id
         LIMIT ?`,
      )
      .bind(normaliseLimit(limit))
      .all<TransactionRow>();
    return results.map(toTransaction);
  }

  async updateTransaction(
    transactionId: string,
    patch: TransactionPatch,
  ): Promise<BudgetTransaction> {
    const assignments: string[] = [];
    const values: (string | number | null)[] = [];

    addUpdate(assignments, values, 'account_id', patch.accountId);
    addUpdate(assignments, values, 'payee_id', patch.payeeId);
    addUpdate(assignments, values, 'category_id', patch.categoryId);
    addUpdate(assignments, values, 'amount', patch.amount);
    addUpdate(assignments, values, 'description', patch.description);
    addUpdate(assignments, values, 'notes', patch.notes);
    addUpdate(assignments, values, 'date', patch.date);
    addUpdate(
      assignments,
      values,
      'tombstone',
      patch.tombstone === undefined ? undefined : patch.tombstone ? 1 : 0,
    );

    if (assignments.length === 0) {
      throw new Error('Transaction update cannot be empty');
    }
    validatePatch(patch);
    await validateReference(
      this.database,
      'budget_transactions',
      transactionId,
      'Transaction',
      false,
    );

    const [result] = await this.database.batch([
      this.database
        .prepare(
          `UPDATE budget_transactions
           SET ${assignments.join(', ')}
           WHERE id = ?`,
        )
        .bind(...values, transactionId),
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
    const added = changes.added ?? [];
    const updated = changes.updated ?? [];
    const deleted = changes.deleted ?? [];
    const totalChanges = added.length + updated.length + deleted.length;
    if (totalChanges > 90) {
      throw new Error('Transaction batches must contain 90 changes or fewer');
    }
    await this.assertRevision(changes.revision);
    await validateTransactionChanges(this.database, changes);
    if (browserRegister) {
      await validateOrdinaryRegisterChanges(this.database, changes);
    }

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
      await remapRecordReferences(
        this.database,
        statements,
        'payee_mapping',
        ['targetId', 'target_id'],
        merge.mergeIds,
        merge.targetId,
      );
      if (merge.mergeIds.length > 0) {
        const placeholders_ = placeholders(merge.mergeIds.length);
        statements.push(
          this.database
            .prepare(
              `UPDATE budget_transactions SET payee_id = ?
               WHERE payee_id IN (${placeholders_})`,
            )
            .bind(merge.targetId, ...merge.mergeIds),
          this.database
            .prepare(
              `UPDATE budget_payees SET tombstone = 1
               WHERE id IN (${placeholders_})`,
            )
            .bind(...merge.mergeIds),
        );
      }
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
           SET status = 'verified', completed_at = CURRENT_TIMESTAMP
           WHERE id = ?`,
        )
        .bind(importId),
      this.revisionStatement(),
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
      (changes.payeeMerges?.length ?? 0) +
      (changes.accountCloses?.length ?? 0),
  );
}

async function validateOrdinaryRegisterChanges(
  database: D1Database,
  changes: TransactionChanges,
) {
  const added = changes.added ?? [];
  const updated = changes.updated ?? [];
  const deleted = changes.deleted ?? [];
  if (
    added.some(
      row =>
        row.isParent ||
        row.isChild ||
        row.parentId ||
        row.transferredId ||
        row.startingBalanceFlag ||
        row.pending,
    ) ||
    updated.some(row => row.parentId != null)
  ) {
    throw new Error(
      'Transaction splits and transfers are not supported in this register',
    );
  }
  const blocked = await database
    .prepare(`
    SELECT 1 FROM budget_transactions t
    LEFT JOIN budget_accounts a ON a.id = t.account_id
    LEFT JOIN budget_payees p ON p.id = t.payee_id
    WHERE (t.id IN (SELECT value FROM json_each(?1)) AND
      (t.is_parent = 1 OR t.is_child = 1 OR t.transferred_id IS NOT NULL OR
       p.transfer_acct IS NOT NULL OR t.pending = 1 OR t.tombstone = 1 OR a.closed = 1))
      OR t.id IN (SELECT value FROM json_each(?2))
    UNION ALL
    SELECT 1 FROM budget_payees WHERE transfer_acct IS NOT NULL AND id IN (SELECT value FROM json_each(?3))
    UNION ALL
    SELECT 1 FROM budget_accounts WHERE closed = 1 AND id IN (SELECT value FROM json_each(?4))
    LIMIT 1
  `)
    .bind(
      JSON.stringify([...updated, ...deleted].map(row => row.id)),
      JSON.stringify(added.map(row => row.id)),
      JSON.stringify([...added, ...updated].map(row => row.payeeId)),
      JSON.stringify([...added, ...updated].map(row => row.accountId)),
    )
    .first();
  if (blocked) {
    throw new Error('Transaction cannot be changed in this register');
  }
  for (const row of [...added, ...updated]) {
    validatePatch(row);
  }
}

async function validateTransactionChanges(
  database: D1Database,
  changes: TransactionChanges,
): Promise<void> {
  for (const transaction of changes.added ?? []) {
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
  }
  for (const transaction of changes.updated ?? []) {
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
  }
  for (const transaction of changes.deleted ?? []) {
    await validateReference(
      database,
      'budget_transactions',
      transaction.id,
      'Transaction',
      false,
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
    await validateReference(
      database,
      'budget_payees',
      merge.targetId,
      'Payee merge target',
    );
    for (const id of merge.mergeIds) {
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
  const source = row as unknown as Record<string, unknown>;
  const id = source.id;
  if (typeof id !== 'string' || id.length === 0) {
    throw new Error('Entity id is required');
  }
  if (update) {
    await validateReference(
      database,
      entityTableName(table),
      id,
      'Entity',
      false,
    );
  }
  if (table === 'categories') {
    if (!update && typeof source.categoryGroupId !== 'string') {
      throw new Error('Category group is required');
    }
    await validateReference(
      database,
      'budget_category_groups',
      (source.categoryGroupId ?? null) as string | null,
      'Category group',
    );
  }
  if (table === 'payees') {
    if (!update && typeof source.name !== 'string') {
      throw new Error('Payee name is required');
    }
    await validateReference(
      database,
      'budget_accounts',
      (source.transferAccountId ?? null) as string | null,
      'Transfer account',
    );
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
  const rows = await database
    .prepare(
      `SELECT id, is_income FROM budget_categories
       WHERE id IN (${placeholders(sourceIds.length + 1)})`,
    )
    .bind(...sourceIds, targetId)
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
  const row = await database
    .prepare(`SELECT * FROM ${table} WHERE id = ?`)
    .bind(id)
    .first<Record<string, unknown>>();
  if (row === null) {
    throw new Error(`${label} not found: ${id}`);
  }
  if (requireLive && row.tombstone === 1) {
    throw new Error(`${label} is tombstoned: ${id}`);
  }
  return row;
}

async function addAccountCloseStatements(
  database: D1Database,
  statements: D1PreparedStatement[],
  close: NonNullable<BudgetEntityChanges['accountCloses']>[number],
): Promise<void> {
  const balance = await database
    .prepare(
      `SELECT COALESCE(SUM(amount), 0) AS balance
       FROM budget_transactions WHERE account_id = ? AND tombstone = 0 AND is_child = 0 AND pending = 0`,
    )
    .bind(close.id)
    .first<{ balance: number }>();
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
          'UPDATE budget_accounts SET closed = 1, tombstone = 1 WHERE id = ?',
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

  const accountBalance = balance?.balance ?? 0;
  if (accountBalance !== 0 && close.transferAccountId == null) {
    throw new Error(
      'Account close requires transferAccountId when the balance is non-zero',
    );
  }
  statements.push(
    database
      .prepare('UPDATE budget_accounts SET closed = 1 WHERE id = ?')
      .bind(close.id),
  );
  if (accountBalance === 0 || close.transferAccountId === undefined) {
    return;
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

async function addMoveStatements(
  database: D1Database,
  statements: D1PreparedStatement[],
  table: 'budget_accounts' | 'budget_categories' | 'budget_category_groups',
  move: { id: string; targetId: string | null },
  options: { groupId?: string } = {},
): Promise<void> {
  const { results } = await database
    .prepare(`SELECT id FROM ${table} ORDER BY sort_order, id`)
    .all<{ id: string }>();
  const ids = results.map(row => row.id).filter(id => id !== move.id);
  const targetIndex = move.targetId === null ? -1 : ids.indexOf(move.targetId);
  ids.splice(targetIndex + 1, 0, move.id);

  for (const [index, id] of ids.entries()) {
    const assignments = ['sort_order = ?'];
    const values: (string | number | null)[] = [index + 1];
    if (id === move.id && options.groupId !== undefined) {
      assignments.push('category_group_id = ?');
      values.push(options.groupId);
    }
    statements.push(
      database
        .prepare(`UPDATE ${table} SET ${assignments.join(', ')} WHERE id = ?`)
        .bind(...values, id),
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
  const source = row as unknown as Record<
    string,
    string | number | boolean | null | undefined
  >;
  const assignments: string[] = [];
  const values: (string | number | null)[] = [];
  const fields =
    table === 'accounts'
      ? [
          ['name', source.name],
          [
            'offbudget',
            source.offbudget === undefined
              ? undefined
              : source.offbudget
                ? 1
                : 0,
          ],
          [
            'closed',
            source.closed === undefined ? undefined : source.closed ? 1 : 0,
          ],
          ['sort_order', source.sortOrder],
          [
            'tombstone',
            source.tombstone === undefined
              ? undefined
              : source.tombstone
                ? 1
                : 0,
          ],
          ['account_sync_source', source.accountSyncSource],
          ['last_reconciled', source.lastReconciled],
          ['last_sync', source.lastSync],
          ['bank_sync_status', source.bankSyncStatus],
          ['account_group_id', source.accountGroupId],
        ]
      : table === 'categoryGroups'
        ? [
            ['name', source.name],
            [
              'is_income',
              source.isIncome === undefined
                ? undefined
                : source.isIncome
                  ? 1
                  : 0,
            ],
            ['sort_order', source.sortOrder],
            [
              'tombstone',
              source.tombstone === undefined
                ? undefined
                : source.tombstone
                  ? 1
                  : 0,
            ],
            [
              'hidden',
              source.hidden === undefined ? undefined : source.hidden ? 1 : 0,
            ],
          ]
        : table === 'categories'
          ? [
              ['name', source.name],
              [
                'is_income',
                source.isIncome === undefined
                  ? undefined
                  : source.isIncome
                    ? 1
                    : 0,
              ],
              ['category_group_id', source.categoryGroupId],
              ['sort_order', source.sortOrder],
              [
                'tombstone',
                source.tombstone === undefined
                  ? undefined
                  : source.tombstone
                    ? 1
                    : 0,
              ],
              [
                'hidden',
                source.hidden === undefined ? undefined : source.hidden ? 1 : 0,
              ],
              ['goal_def', source.goalDef],
              ['cleanup_def', source.cleanupDef],
              ['template_settings', source.templateSettings],
            ]
          : [
              ['name', source.name],
              ['transfer_acct', source.transferAccountId],
              [
                'favorite',
                source.favorite === undefined
                  ? undefined
                  : source.favorite
                    ? 1
                    : 0,
              ],
              [
                'learn_categories',
                source.learnCategories === undefined
                  ? undefined
                  : source.learnCategories
                    ? 1
                    : 0,
              ],
              [
                'tombstone',
                source.tombstone === undefined
                  ? undefined
                  : source.tombstone
                    ? 1
                    : 0,
              ],
              ['category', source.category],
            ];
  for (const [column, value] of fields) {
    addUpdate(assignments, values, String(column), entityValue(value));
  }
  if (assignments.length === 0) {
    throw new Error('Entity update cannot be empty');
  }
  return database
    .prepare(
      `UPDATE ${entityTableName(table)} SET ${assignments.join(', ')} WHERE id = ?`,
    )
    .bind(...values, source.id);
}

function entityValue(
  value: string | number | boolean | null | undefined,
): string | number | null | undefined {
  return typeof value === 'boolean' ? undefined : value;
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
  const columns = ['import_id', ...columnsForTable(table)];

  if (table.endsWith('accounts')) {
    const account = row as BudgetAccountImport;
    return database
      .prepare(
        `INSERT OR REPLACE INTO ${table} (
           ${columns.join(', ')}
         ) VALUES (${placeholders(columns.length)})`,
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
        `INSERT OR REPLACE INTO ${table}
         (${columns.join(', ')}) VALUES (${placeholders(columns.length)})`,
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
        `INSERT OR REPLACE INTO ${table}
         (${columns.join(', ')}) VALUES (${placeholders(columns.length)})`,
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
        `INSERT OR REPLACE INTO ${table}
         (${columns.join(', ')}) VALUES (${placeholders(columns.length)})`,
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
      `INSERT OR REPLACE INTO ${table} (
         ${columns.join(', ')}
       ) VALUES (${placeholders(columns.length)})`,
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
  const columns = columnsForTable('transactions');
  return database
    .prepare(
      `INSERT OR REPLACE INTO budget_transactions (
         ${columns.join(', ')}
       ) VALUES (${placeholders(columns.length)})`,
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
  const assignments: string[] = [];
  const values: (string | number | null)[] = [];
  addUpdate(assignments, values, 'account_id', transaction.accountId);
  addUpdate(assignments, values, 'payee_id', transaction.payeeId);
  addUpdate(assignments, values, 'category_id', transaction.categoryId);
  addUpdate(assignments, values, 'amount', transaction.amount);
  addUpdate(assignments, values, 'description', transaction.description);
  addUpdate(assignments, values, 'notes', transaction.notes);
  addUpdate(assignments, values, 'date', transaction.date);
  addUpdate(assignments, values, 'parent_id', transaction.parentId);
  addUpdate(assignments, values, 'sort_order', transaction.sortOrder);
  addUpdate(
    assignments,
    values,
    'cleared',
    transaction.cleared === undefined ? undefined : transaction.cleared ? 1 : 0,
  );
  addUpdate(
    assignments,
    values,
    'pending',
    transaction.pending === undefined ? undefined : transaction.pending ? 1 : 0,
  );
  addUpdate(
    assignments,
    values,
    'reconciled',
    transaction.reconciled === undefined
      ? undefined
      : transaction.reconciled
        ? 1
        : 0,
  );
  addUpdate(assignments, values, 'schedule', transaction.schedule);
  addUpdate(assignments, values, 'raw_synced_data', transaction.rawSyncedData);
  addUpdate(
    assignments,
    values,
    'tombstone',
    transaction.tombstone === undefined
      ? undefined
      : transaction.tombstone
        ? 1
        : 0,
  );
  if (assignments.length === 0) {
    throw new Error('Transaction update cannot be empty');
  }
  return database
    .prepare(
      `UPDATE budget_transactions SET ${assignments.join(', ')} WHERE id = ?`,
    )
    .bind(...values, transaction.id);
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

function placeholders(count: number): string {
  return Array.from({ length: count }, () => '?').join(', ');
}

function columnsForTable(table: string): string[] {
  if (table.endsWith('accounts')) {
    return [
      'id',
      'name',
      'account_id',
      'balance_current',
      'balance_available',
      'balance_limit',
      'mask',
      'official_name',
      'type',
      'subtype',
      'bank',
      'sort_order',
      'offbudget',
      'closed',
      'tombstone',
      'account_sync_source',
      'last_reconciled',
      'last_sync',
      'bank_sync_status',
      'account_group_id',
    ];
  }
  if (table.endsWith('category_groups')) {
    return ['id', 'name', 'is_income', 'sort_order', 'tombstone', 'hidden'];
  }
  if (table.endsWith('categories')) {
    return [
      'id',
      'name',
      'is_income',
      'category_group_id',
      'sort_order',
      'tombstone',
      'hidden',
      'goal_def',
      'cleanup_def',
      'template_settings',
    ];
  }
  if (table.endsWith('payees')) {
    return [
      'id',
      'name',
      'transfer_acct',
      'favorite',
      'learn_categories',
      'tombstone',
      'category',
    ];
  }
  return [
    'id',
    'account_id',
    'payee_id',
    'category_id',
    'amount',
    'description',
    'notes',
    'date',
    'financial_id',
    'type',
    'location',
    'error',
    'imported_description',
    'starting_balance_flag',
    'transferred_id',
    'sort_order',
    'is_parent',
    'is_child',
    'tombstone',
    'parent_id',
    'cleared',
    'pending',
    'reconciled',
    'schedule',
    'raw_synced_data',
  ];
}

function addUpdate(
  assignments: string[],
  values: (string | number | null)[],
  column: string,
  value: string | number | null | undefined,
): void {
  if (value !== undefined) {
    assignments.push(`${column} = ?`);
    values.push(value);
  }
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
  records: BudgetRecordRow[],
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
