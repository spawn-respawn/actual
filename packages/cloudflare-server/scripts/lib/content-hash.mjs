import { createHash } from 'node:crypto';

export const coreTableColumns = {
  accounts: [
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
  categoryGroups: [
    'id',
    'name',
    'is_income',
    'sort_order',
    'tombstone',
    'hidden',
  ],
  categories: [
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
  payees: [
    'id',
    'name',
    'transfer_acct',
    'favorite',
    'learn_categories',
    'tombstone',
    'category',
  ],
  transactions: [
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
  records: ['table_name', 'record_key', 'row_json'],
};

export function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

export function normalizeRow(columns, row) {
  return columns.map(column => {
    const value = row[column];
    if (value === undefined) return null;
    if (Buffer.isBuffer(value) || value instanceof Uint8Array) {
      return {
        type: 'Buffer',
        data: Buffer.from(value).toString('base64'),
      };
    }
    return value;
  });
}

export function hashRows(columns, rows) {
  const rowHashes = rows.map(row =>
    sha256(JSON.stringify(normalizeRow(columns, row))),
  );
  return sha256(`${columns.join(',')}\n${rowHashes.join('')}`);
}

export function hashBudgetTables(tables) {
  const parts = [];
  for (const [name, columns, rows] of tables) {
    parts.push(`${name}:${hashRows(columns, rows)}`);
  }
  return sha256(parts.join('\n'));
}

export function recordsFromSourceTables(rowsByTable) {
  const records = [];
  for (const [tableName, rows] of rowsByTable) {
    for (const row of rows) {
      records.push({
        table_name: tableName,
        record_key: recordKey(row),
        row_json: JSON.stringify(row),
      });
    }
  }
  records.sort((left, right) => {
    if (left.table_name !== right.table_name) {
      return left.table_name < right.table_name ? -1 : 1;
    }
    if (left.record_key === right.record_key) return 0;
    return left.record_key < right.record_key ? -1 : 1;
  });
  return records;
}

export function recordKey(row) {
  if (typeof row.id === 'string' && row.id.length > 0) return row.id;
  if (typeof row.schedule_id === 'string' && row.schedule_id.length > 0) {
    return row.schedule_id;
  }
  return sha256(JSON.stringify(row, Object.keys(row).sort()));
}

export function sourceBudgetHash({
  accounts,
  categoryGroups,
  categories,
  payees,
  transactions,
  records,
}) {
  const byId = rows =>
    [...rows].sort((left, right) => {
      const leftId = String(left.id ?? '');
      const rightId = String(right.id ?? '');
      return leftId < rightId ? -1 : leftId > rightId ? 1 : 0;
    });
  return hashBudgetTables([
    ['accounts', coreTableColumns.accounts, byId(accounts)],
    ['category-groups', coreTableColumns.categoryGroups, byId(categoryGroups)],
    ['categories', coreTableColumns.categories, byId(categories)],
    ['payees', coreTableColumns.payees, byId(payees)],
    ['transactions', coreTableColumns.transactions, byId(transactions)],
    ['additional-tables', coreTableColumns.records, records],
  ]);
}

export function destinationBudgetHash({
  accounts,
  categoryGroups,
  categories,
  payees,
  transactions,
  records,
}) {
  return sourceBudgetHash({
    accounts,
    categoryGroups,
    categories,
    payees,
    transactions,
    records,
  });
}
