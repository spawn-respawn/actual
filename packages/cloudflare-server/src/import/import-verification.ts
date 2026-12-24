import { BudgetMutationError } from '#server/hosted-errors';

type CoreTable = {
  name: string;
  staging: string;
  destination: string;
  columns: readonly string[];
};

const CORE_TABLES: readonly CoreTable[] = [
  {
    name: 'accounts',
    staging: 'budget_import_accounts',
    destination: 'budget_accounts',
    columns: [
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
  },
  {
    name: 'category-groups',
    staging: 'budget_import_category_groups',
    destination: 'budget_category_groups',
    columns: ['id', 'name', 'is_income', 'sort_order', 'tombstone', 'hidden'],
  },
  {
    name: 'categories',
    staging: 'budget_import_categories',
    destination: 'budget_categories',
    columns: [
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
  },
  {
    name: 'payees',
    staging: 'budget_import_payees',
    destination: 'budget_payees',
    columns: [
      'id',
      'name',
      'transfer_acct',
      'favorite',
      'learn_categories',
      'tombstone',
      'category',
    ],
  },
  {
    name: 'transactions',
    staging: 'budget_import_transactions',
    destination: 'budget_transactions',
    columns: [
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
  },
];

const RECORD_COLUMNS = ['table_name', 'record_key', 'row_json'] as const;
const PAGE_SIZE = 90;

export async function validateImportedBudget(
  database: D1Database,
  importId: string,
): Promise<void> {
  await validateCoreRows(database, 'budget_import_', importId);
  await validateRecordRows(database, 'budget_import_records', importId);
  await assertNoViolation(
    database,
    `SELECT c.id
     FROM budget_import_categories c
     LEFT JOIN budget_import_category_groups g
       ON g.import_id = c.import_id AND g.id = c.category_group_id
     WHERE c.import_id = ? AND c.category_group_id IS NOT NULL AND g.id IS NULL
     LIMIT 1`,
    [importId],
    'Import category references a missing category group',
  );
  await assertNoViolation(
    database,
    `SELECT p.id
     FROM budget_import_payees p
     LEFT JOIN budget_import_accounts a
       ON a.import_id = p.import_id AND a.id = p.transfer_acct
     WHERE p.import_id = ? AND p.transfer_acct IS NOT NULL AND a.id IS NULL
     LIMIT 1`,
    [importId],
    'Import payee references a missing transfer account',
  );
  await assertNoViolation(
    database,
    `SELECT t.id
     FROM budget_import_transactions t
     LEFT JOIN budget_import_accounts a
       ON a.import_id = t.import_id AND a.id = t.account_id
     WHERE t.import_id = ? AND t.account_id IS NOT NULL AND a.id IS NULL
     LIMIT 1`,
    [importId],
    'Import transaction references a missing account',
  );
  await assertNoViolation(
    database,
    `SELECT t.id
     FROM budget_import_transactions t
     LEFT JOIN budget_import_payees p
       ON p.import_id = t.import_id AND p.id = t.payee_id
     WHERE t.import_id = ? AND t.payee_id IS NOT NULL AND p.id IS NULL
     LIMIT 1`,
    [importId],
    'Import transaction references a missing payee',
  );
  await assertNoViolation(
    database,
    `SELECT t.id
     FROM budget_import_transactions t
     LEFT JOIN budget_import_categories c
       ON c.import_id = t.import_id AND c.id = t.category_id
     WHERE t.import_id = ? AND t.category_id IS NOT NULL AND c.id IS NULL
     LIMIT 1`,
    [importId],
    'Import transaction references a missing category',
  );
  await assertNoViolation(
    database,
    `SELECT t.id
     FROM budget_import_transactions t
     LEFT JOIN budget_import_transactions p
       ON p.import_id = t.import_id AND p.id = t.parent_id
     WHERE t.import_id = ? AND t.parent_id IS NOT NULL AND p.id IS NULL
     LIMIT 1`,
    [importId],
    'Import transaction references a missing parent transaction',
  );
  await assertNoViolation(
    database,
    `SELECT t.id
     FROM budget_import_transactions t
     LEFT JOIN budget_import_transactions p
       ON p.import_id = t.import_id AND p.id = t.transferred_id
     WHERE t.import_id = ? AND t.transferred_id IS NOT NULL AND p.id IS NULL
     LIMIT 1`,
    [importId],
    'Import transaction references a missing transfer counterpart',
  );
  await assertRecordReferences(database, 'budget_import_records', importId);
}

export async function validateDestinationBudget(
  database: D1Database,
): Promise<void> {
  await validateCoreRows(database, '', null);
  await validateRecordRows(database, 'budget_records', null);
  await assertNoViolation(
    database,
    `SELECT c.id
     FROM budget_categories c
     LEFT JOIN budget_category_groups g ON g.id = c.category_group_id
     WHERE c.category_group_id IS NOT NULL AND g.id IS NULL
     LIMIT 1`,
    [],
    'Destination category references a missing category group',
  );
  await assertNoViolation(
    database,
    `SELECT p.id
     FROM budget_payees p
     LEFT JOIN budget_accounts a ON a.id = p.transfer_acct
     WHERE p.transfer_acct IS NOT NULL AND a.id IS NULL
     LIMIT 1`,
    [],
    'Destination payee references a missing transfer account',
  );
  await assertNoViolation(
    database,
    `SELECT t.id
     FROM budget_transactions t
     LEFT JOIN budget_accounts a ON a.id = t.account_id
     WHERE t.account_id IS NOT NULL AND a.id IS NULL
     LIMIT 1`,
    [],
    'Destination transaction references a missing account',
  );
  await assertNoViolation(
    database,
    `SELECT t.id
     FROM budget_transactions t
     LEFT JOIN budget_payees p ON p.id = t.payee_id
     WHERE t.payee_id IS NOT NULL AND p.id IS NULL
     LIMIT 1`,
    [],
    'Destination transaction references a missing payee',
  );
  await assertNoViolation(
    database,
    `SELECT t.id
     FROM budget_transactions t
     LEFT JOIN budget_categories c ON c.id = t.category_id
     WHERE t.category_id IS NOT NULL AND c.id IS NULL
     LIMIT 1`,
    [],
    'Destination transaction references a missing category',
  );
  await assertNoViolation(
    database,
    `SELECT t.id
     FROM budget_transactions t
     LEFT JOIN budget_transactions p ON p.id = t.parent_id
     WHERE t.parent_id IS NOT NULL AND p.id IS NULL
     LIMIT 1`,
    [],
    'Destination transaction references a missing parent transaction',
  );
  await assertNoViolation(
    database,
    `SELECT t.id
     FROM budget_transactions t
     LEFT JOIN budget_transactions p ON p.id = t.transferred_id
     WHERE t.transferred_id IS NOT NULL AND p.id IS NULL
     LIMIT 1`,
    [],
    'Destination transaction references a missing transfer counterpart',
  );
  await assertRecordReferences(database, 'budget_records', null);
}

export async function hashImportedBudget(
  database: D1Database,
  importId: string,
): Promise<string> {
  return hashBudget(database, 'staging', importId);
}

export async function hashDestinationBudget(
  database: D1Database,
): Promise<string> {
  return hashBudget(database, 'destination', null);
}

async function hashBudget(
  database: D1Database,
  source: 'staging' | 'destination',
  importId: string | null,
): Promise<string> {
  const parts: string[] = [];
  for (const table of CORE_TABLES) {
    const tableName = source === 'staging' ? table.staging : table.destination;
    const rows = await readPagedRows(
      database,
      tableName,
      table.columns,
      source === 'staging' ? 'import_id' : null,
      importId,
      'id',
    );
    parts.push(`${table.name}:${await hashRows(table.columns, rows)}`);
  }
  const records = await readPagedRecordRows(
    database,
    source === 'staging' ? 'budget_import_records' : 'budget_records',
    source === 'staging' ? 'import_id' : null,
    importId,
  );
  parts.push(`additional-tables:${await hashRows(RECORD_COLUMNS, records)}`);
  return sha256(parts.join('\n'));
}

async function validateCoreRows(
  database: D1Database,
  prefix: string,
  importId: string | null,
): Promise<void> {
  for (const table of CORE_TABLES) {
    const tableName = prefix === '' ? table.destination : table.staging;
    const filter = importId === null ? '' : 'AND import_id = ?';
    await assertNoViolation(
      database,
      `SELECT id FROM ${tableName}
       WHERE (id IS NULL OR id = '') ${filter} LIMIT 1`,
      importId === null ? [] : [importId],
      `${prefix === '' ? 'Destination' : 'Import'} ${table.name} row is missing an id`,
    );
  }
  const stagingPrefix = prefix !== '';
  const tableFor = (name: string) =>
    stagingPrefix ? `${prefix}${name}` : `budget_${name}`;
  const importPrefix = (alias: string) =>
    stagingPrefix ? `${alias}.import_id = ? AND ` : '';
  const params = () => (stagingPrefix && importId !== null ? [importId] : []);
  await assertNoViolation(
    database,
    `SELECT t.id FROM ${tableFor('transactions')} t
     WHERE ${importPrefix('t')}(
       typeof(t.amount) != 'integer' OR
       (t.date IS NOT NULL AND typeof(t.date) != 'integer') OR
       (t.cleared != 0 AND t.cleared != 1) OR
       (t.pending != 0 AND t.pending != 1) OR
       (t.reconciled != 0 AND t.reconciled != 1) OR
       (t.tombstone != 0 AND t.tombstone != 1)
     ) LIMIT 1`,
    params(),
    `${stagingPrefix ? 'Import' : 'Destination'} transaction has invalid field types`,
  );
}

async function validateRecordRows(
  database: D1Database,
  tableName: string,
  importId: string | null,
): Promise<void> {
  const filter = importId === null ? '' : 'AND import_id = ?';
  await assertNoViolation(
    database,
    `SELECT rowid FROM ${tableName}
     WHERE (json_valid(row_json) = 0 OR json_type(row_json) != 'object')
     ${filter} LIMIT 1`,
    importId === null ? [] : [importId],
    `${importId === null ? 'Destination' : 'Import'} record is not a JSON object`,
  );
}

async function assertRecordReferences(
  database: D1Database,
  tableName: string,
  importId: string | null,
): Promise<void> {
  const filter = importId === null ? '' : 'AND r.import_id = ?';
  const params = importId === null ? [] : [importId];
  await assertNoViolation(
    database,
    `SELECT r.record_key
     FROM ${tableName} r
     WHERE r.table_name = 'category_mapping'
       AND json_extract(r.row_json, '$.transferId') IS NOT NULL
       AND NOT EXISTS (
         SELECT 1 FROM ${importId === null ? 'budget_categories' : 'budget_import_categories'} c
         WHERE c.id = json_extract(r.row_json, '$.transferId')
           ${importId === null ? '' : 'AND c.import_id = r.import_id'}
       )
       ${filter} LIMIT 1`,
    params,
    'Category mapping references a missing transfer category',
  );
  await assertNoViolation(
    database,
    `SELECT r.record_key
     FROM ${tableName} r
     WHERE r.table_name = 'payee_mapping'
       AND json_extract(r.row_json, '$.targetId') IS NOT NULL
       AND NOT EXISTS (
         SELECT 1 FROM ${importId === null ? 'budget_payees' : 'budget_import_payees'} p
         WHERE p.id = json_extract(r.row_json, '$.targetId')
           ${importId === null ? '' : 'AND p.import_id = r.import_id'}
       )
       ${filter} LIMIT 1`,
    params,
    'Payee mapping references a missing target payee',
  );
}

async function assertNoViolation(
  database: D1Database,
  statement: string,
  parameters: readonly (string | number | null)[],
  message: string,
): Promise<void> {
  const row = await database
    .prepare(statement)
    .bind(...parameters)
    .first();
  if (row !== null) {
    throw new BudgetMutationError({ kind: 'invalid', message });
  }
}

async function readPagedRows(
  database: D1Database,
  table: string,
  columns: readonly string[],
  importColumn: string | null,
  importId: string | null,
  keyColumn: string,
): Promise<Record<string, unknown>[]> {
  const rows: Record<string, unknown>[] = [];
  let lastKey: string | null = null;
  const columnList = columns.join(', ');
  while (true) {
    const filters: string[] = [];
    const parameters: (string | number | null)[] = [];
    if (importColumn !== null) {
      filters.push(`${importColumn} = ?`);
      parameters.push(importId);
    }
    if (lastKey !== null) {
      filters.push(`${keyColumn} > ?`);
      parameters.push(lastKey);
    }
    const where = filters.length > 0 ? `WHERE ${filters.join(' AND ')}` : '';
    const statement = `SELECT ${columnList} FROM ${table} ${where}
         ORDER BY ${keyColumn} LIMIT ?`;
    const result = await database
      .prepare(statement)
      .bind(...parameters, PAGE_SIZE)
      .all<Record<string, unknown>>();
    if (result.results.length === 0) break;
    rows.push(...result.results);
    const key = result.results.at(-1)?.[keyColumn];
    if (typeof key !== 'string') break;
    lastKey = key;
    if (result.results.length < PAGE_SIZE) break;
  }
  return rows;
}

async function readPagedRecordRows(
  database: D1Database,
  table: string,
  importColumn: string | null,
  importId: string | null,
): Promise<Record<string, unknown>[]> {
  const rows: Record<string, unknown>[] = [];
  let lastTable: string | null = null;
  let lastKey: string | null = null;
  while (true) {
    const filters: string[] = [];
    const parameters: (string | number | null)[] = [];
    if (importColumn !== null) {
      filters.push(`${importColumn} = ?`);
      parameters.push(importId);
    }
    if (lastTable !== null && lastKey !== null) {
      filters.push('(table_name > ? OR (table_name = ? AND record_key > ?))');
      parameters.push(lastTable, lastTable, lastKey);
    }
    const where = filters.length > 0 ? `WHERE ${filters.join(' AND ')}` : '';
    const statement = `SELECT ${RECORD_COLUMNS.join(', ')} FROM ${table} ${where}
         ORDER BY table_name, record_key LIMIT ?`;
    const result = await database
      .prepare(statement)
      .bind(...parameters, PAGE_SIZE)
      .all<Record<string, unknown>>();
    if (result.results.length === 0) break;
    rows.push(...result.results);
    const last = result.results.at(-1);
    if (
      typeof last?.table_name !== 'string' ||
      typeof last.record_key !== 'string'
    ) {
      break;
    }
    lastTable = last.table_name;
    lastKey = last.record_key;
    if (result.results.length < PAGE_SIZE) break;
  }
  return rows;
}

async function hashRows(
  columns: readonly string[],
  rows: readonly Record<string, unknown>[],
): Promise<string> {
  const rowHashes: string[] = [];
  for (const row of rows) {
    const values = columns.map(column =>
      row[column] === undefined ? null : row[column],
    );
    rowHashes.push(await sha256(JSON.stringify(values)));
  }
  return sha256(`${columns.join(',')}\n${rowHashes.join('')}`);
}

async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(value),
  );
  return Array.from(new Uint8Array(digest), byte =>
    byte.toString(16).padStart(2, '0'),
  ).join('');
}
