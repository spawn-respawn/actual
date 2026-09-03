import { createHash } from 'node:crypto';
import { writeFile } from 'node:fs/promises';

import Database from 'better-sqlite3';

const [inputPath, outputPath] = process.argv.slice(2);

if (!inputPath || !outputPath) {
  throw new Error(
    'Usage: node scripts/export-sqlite-to-d1.mjs <sqlite-file> <sql-file>',
  );
}

const input = new Database(inputPath, { readonly: true });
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
  'PRAGMA foreign_keys = ON;',
  'DELETE FROM budget_transactions;',
  'DELETE FROM budget_payees;',
  'DELETE FROM budget_categories;',
  'DELETE FROM budget_category_groups;',
  'DELETE FROM budget_accounts;',
  'DELETE FROM budget_records;',
];

appendRows(
  'budget_accounts',
  [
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
  'budget_category_groups',
  ['id', 'name', 'is_income', 'sort_order', 'tombstone', 'hidden'],
  input.prepare('SELECT * FROM category_groups').all(),
  row => [
    row.id,
    row.name ?? '',
    row.is_income,
    row.sort_order,
    row.tombstone,
    row.hidden,
  ],
);

appendRows(
  'budget_categories',
  [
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
    row.id,
    row.name ?? '',
    row.is_income,
    row.cat_group,
    row.sort_order,
    row.tombstone,
    row.hidden,
    row.goal_def,
    row.cleanup_def,
    row.template_settings,
  ],
);

appendRows(
  'budget_payees',
  [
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
  'budget_transactions',
  [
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
    row.id,
    row.acct,
    row.description,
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
    row.cleared,
    row.pending,
    row.reconciled,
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
for (const table of additionalTables) {
  if (!availableTables.has(table)) continue;
  appendRows(
    'budget_records',
    ['table_name', 'record_key', 'row_json'],
    input.prepare(`SELECT * FROM ${table}`).all(),
    row => [table, recordKey(row), JSON.stringify(row)],
  );
}

input.close();
await writeFile(outputPath, `${statements.join('\n')}\n`);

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
