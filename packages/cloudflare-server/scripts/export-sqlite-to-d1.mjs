import { createHash } from 'node:crypto';
import { writeFile } from 'node:fs/promises';

import Database from 'better-sqlite3';

const args = process.argv.slice(2);
const inputPath = args[0];
const outputPath = args[1];
const importIdArgument = args.find(arg => arg.startsWith('--import-id='));
const importId =
  importIdArgument?.slice('--import-id='.length) || `sqlite-${Date.now()}`;
const sourceFingerprintMarker = '__SOURCE_FINGERPRINT__';

if (
  !inputPath ||
  !outputPath ||
  args.some(
    arg =>
      arg !== inputPath &&
      arg !== outputPath &&
      !arg.startsWith('--import-id='),
  )
) {
  throw new Error(
    'Usage: node scripts/export-sqlite-to-d1.mjs <sqlite-file> <sql-file> [--import-id=<id>]',
  );
}

const input = new Database(inputPath, { readonly: true });
const hasPayeeMapping = input
  .prepare(
    "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'payee_mapping'",
  )
  .get();
const mappedPayees = new Map(
  hasPayeeMapping
    ? input
        .prepare(`
  SELECT m.id, p.id AS targetId FROM payee_mapping m
  JOIN payees p ON p.id = m.targetId AND coalesce(p.tombstone, 0) = 0
`)
        .all()
        .map(({ id, targetId }) => [id, targetId])
    : [],
);
const additionalTables = [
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
];
const statements = [
  'BEGIN TRANSACTION;',
  `INSERT OR REPLACE INTO import_runs (id, source_fingerprint, status)
   VALUES (${sqlLiteral(importId)}, ${sqlLiteral(sourceFingerprintMarker)}, 'started');`,
  `DELETE FROM budget_import_accounts WHERE import_id = ${sqlLiteral(importId)};`,
  `DELETE FROM budget_import_category_groups WHERE import_id = ${sqlLiteral(importId)};`,
  `DELETE FROM budget_import_categories WHERE import_id = ${sqlLiteral(importId)};`,
  `DELETE FROM budget_import_payees WHERE import_id = ${sqlLiteral(importId)};`,
  `DELETE FROM budget_import_transactions WHERE import_id = ${sqlLiteral(importId)};`,
  `DELETE FROM budget_import_records WHERE import_id = ${sqlLiteral(importId)};`,
  'PRAGMA foreign_keys = ON;',
];

appendRows(
  'budget_import_accounts',
  [
    'import_id',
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
  ],
  input.prepare('SELECT * FROM accounts').all(),
  row => [
    importId,
    row.id,
    row.name ?? '',
    row.account_id,
    row.balance_current,
    row.balance_available,
    row.balance_limit,
    row.mask,
    row.official_name,
    row.type,
    row.subtype,
    row.bank,
    row.sort_order,
    row.offbudget,
    row.closed,
    row.tombstone,
    row.account_sync_source,
    row.last_reconciled,
    row.last_sync,
    row.bank_sync_status,
    row.account_group_id,
  ],
);

appendRows(
  'budget_import_category_groups',
  ['import_id', 'id', 'name', 'is_income', 'sort_order', 'tombstone', 'hidden'],
  input.prepare('SELECT * FROM category_groups').all(),
  row => [
    importId,
    row.id,
    row.name ?? '',
    row.is_income,
    row.sort_order,
    row.tombstone,
    row.hidden ?? 0,
  ],
);

appendRows(
  'budget_import_categories',
  [
    'import_id',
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
  ],
  input.prepare('SELECT * FROM categories').all(),
  row => [
    importId,
    row.id,
    row.name ?? '',
    row.is_income,
    row.cat_group,
    row.sort_order,
    row.tombstone,
    row.hidden ?? 0,
    row.goal_def,
    row.cleanup_def,
    row.template_settings,
  ],
);

appendRows(
  'budget_import_payees',
  [
    'import_id',
    'id',
    'name',
    'transfer_acct',
    'favorite',
    'learn_categories',
    'tombstone',
    'category',
  ],
  input.prepare('SELECT * FROM payees').all(),
  row => [
    importId,
    row.id,
    row.name ?? '',
    row.transfer_acct,
    row.favorite,
    row.learn_categories,
    row.tombstone,
    row.category,
  ],
);

appendRows(
  'budget_import_transactions',
  [
    'import_id',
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
  ],
  input.prepare('SELECT * FROM transactions').all(),
  row => [
    importId,
    row.id,
    row.acct,
    mappedPayees.get(row.payee ?? row.description) ?? row.payee,
    row.category,
    row.amount ?? 0,
    row.description,
    row.notes,
    row.date,
    row.financial_id,
    row.type,
    row.location,
    row.error,
    row.imported_description,
    row.starting_balance_flag,
    row.transferred_id,
    row.sort_order,
    row.isParent,
    row.isChild,
    row.tombstone,
    row.parent_id,
    row.cleared ?? 1,
    row.pending ?? 0,
    row.reconciled ?? 0,
    row.schedule,
    row.raw_synced_data,
  ],
);

const availableTables = new Set(
  input
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
    .pluck()
    .all(),
);
const foreignKeyViolations = input.prepare('PRAGMA foreign_key_check').all();
if (foreignKeyViolations.length > 0) {
  input.close();
  throw new Error(
    `Source database has ${foreignKeyViolations.length} foreign-key violations`,
  );
}
for (const table of additionalTables) {
  if (!availableTables.has(table)) continue;
  appendRows(
    'budget_import_records',
    ['import_id', 'table_name', 'record_key', 'row_json'],
    input.prepare(`SELECT * FROM ${table}`).all(),
    row => [importId, table, recordKey(row), JSON.stringify(row)],
  );
}

const sourceFingerprint = createHash('sha256')
  .update(statements.slice(9).join('\n'))
  .digest('hex');
const importIdLiteral = sqlLiteral(importId);
statements.push(
  'DELETE FROM budget_transactions;',
  'DELETE FROM budget_payees;',
  'DELETE FROM budget_categories;',
  'DELETE FROM budget_category_groups;',
  'DELETE FROM budget_accounts;',
  'DELETE FROM budget_records;',
  `INSERT OR REPLACE INTO budget_accounts
   (id, name, account_id, balance_current, balance_available, balance_limit,
     mask, official_name, type, subtype, bank, sort_order, offbudget, closed,
     tombstone, account_sync_source, last_reconciled, last_sync, bank_sync_status,
     account_group_id)
   SELECT id, name, account_id, balance_current, balance_available, balance_limit,
     mask, official_name, type, subtype, bank, sort_order, offbudget, closed,
     tombstone, account_sync_source, last_reconciled, last_sync, bank_sync_status,
     account_group_id
   FROM budget_import_accounts WHERE import_id = ${importIdLiteral};`,
  `INSERT OR REPLACE INTO budget_category_groups
   (id, name, is_income, sort_order, tombstone, hidden)
   SELECT id, name, is_income, sort_order, tombstone, hidden
   FROM budget_import_category_groups WHERE import_id = ${importIdLiteral};`,
  `INSERT OR REPLACE INTO budget_categories
   (id, name, is_income, category_group_id, sort_order, tombstone, hidden,
     goal_def, cleanup_def, template_settings)
   SELECT id, name, is_income, category_group_id, sort_order, tombstone, hidden,
     goal_def, cleanup_def, template_settings
   FROM budget_import_categories WHERE import_id = ${importIdLiteral};`,
  `INSERT OR REPLACE INTO budget_payees
   (id, name, transfer_acct, favorite, learn_categories, tombstone, category)
   SELECT id, name, transfer_acct, favorite, learn_categories, tombstone, category
   FROM budget_import_payees WHERE import_id = ${importIdLiteral};`,
  `INSERT OR REPLACE INTO budget_transactions
   (id, account_id, payee_id, category_id, amount, description, notes, date,
     financial_id, type, location, error, imported_description, starting_balance_flag,
     transferred_id, sort_order, is_parent, is_child, tombstone, parent_id, cleared,
     pending, reconciled, schedule, raw_synced_data)
   SELECT id, account_id, payee_id, category_id, amount, description, notes, date,
     financial_id, type, location, error, imported_description, starting_balance_flag,
     transferred_id, sort_order, is_parent, is_child, tombstone, parent_id, cleared,
     pending, reconciled, schedule, raw_synced_data
   FROM budget_import_transactions WHERE import_id = ${importIdLiteral};`,
  `INSERT OR REPLACE INTO budget_records (table_name, record_key, row_json)
   SELECT table_name, record_key, row_json
   FROM budget_import_records WHERE import_id = ${importIdLiteral};`,
  `DELETE FROM budget_import_accounts WHERE import_id = ${importIdLiteral};`,
  `DELETE FROM budget_import_category_groups WHERE import_id = ${importIdLiteral};`,
  `DELETE FROM budget_import_categories WHERE import_id = ${importIdLiteral};`,
  `DELETE FROM budget_import_payees WHERE import_id = ${importIdLiteral};`,
  `DELETE FROM budget_import_transactions WHERE import_id = ${importIdLiteral};`,
  `DELETE FROM budget_import_records WHERE import_id = ${importIdLiteral};`,
  `UPDATE import_runs SET source_fingerprint = ${sqlLiteral(sourceFingerprint)},
   status = 'verified', completed_at = CURRENT_TIMESTAMP WHERE id = ${importIdLiteral};`,
  'COMMIT;',
);

input.close();
await writeFile(
  outputPath,
  `${statements.join('\n').replace(sourceFingerprintMarker, sourceFingerprint)}\n`,
);

function appendRows(table, columns, rows, valuesFor) {
  for (const row of rows) {
    statements.push(
      `INSERT INTO ${table} (${columns.join(', ')}) VALUES (${valuesFor(row)
        .map(sqlLiteral)
        .join(', ')});`,
    );
  }
}

function sqlLiteral(value) {
  if (value === null || value === undefined) {
    return 'NULL';
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new Error(`Cannot export non-finite number: ${value}`);
    }
    return String(value);
  }
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) {
    return `X'${Buffer.from(value).toString('hex')}'`;
  }
  return `'${String(value).replaceAll("'", "''")}'`;
}

function recordKey(row) {
  if (typeof row.id === 'string' && row.id.length > 0) return row.id;
  if (typeof row.schedule_id === 'string' && row.schedule_id.length > 0) {
    return row.schedule_id;
  }
  return createHash('sha256')
    .update(JSON.stringify(row, Object.keys(row).sort()))
    .digest('hex');
}
