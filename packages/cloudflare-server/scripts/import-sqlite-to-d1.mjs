import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { promisify } from 'node:util';

import Database from 'better-sqlite3';

import {
  coreTableColumns,
  destinationBudgetHash,
} from './lib/content-hash.mjs';

const execFileAsync = promisify(execFile);
const args = process.argv.slice(2).filter(arg => arg !== '--');
const inputPath = args.find(arg => !arg.startsWith('--'));
const isRemote = args.includes('--remote');
const localState = process.env.ACTUAL_D1_STATE;
const targetArgs = isRemote
  ? ['--env', 'production']
  : localState
    ? ['--persist-to', resolve(localState)]
    : [];
const backupArgument = args.find(arg => arg.startsWith('--backup='));
const backupPath = backupArgument?.slice('--backup='.length);

if (
  !inputPath ||
  args.some(
    arg =>
      arg !== inputPath && arg !== '--remote' && !arg.startsWith('--backup='),
  ) ||
  (isRemote && !backupPath)
) {
  throw new Error(
    'Usage: npm run import:sqlite -- <sqlite-file> [--remote] [--backup=<backup.sql>]\n' +
      'Remote imports require a verified backup path and target the production D1 database.',
  );
}

const sourcePath = isAbsolute(inputPath)
  ? inputPath
  : resolve(new URL('../../..', import.meta.url).pathname, inputPath);
const source = new Database(sourcePath, { readonly: true });
const requiredTables = [
  'accounts',
  'category_groups',
  'categories',
  'payees',
  'transactions',
];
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
const availableTables = new Set(
  source
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
    .pluck()
    .all(),
);
const missingTables = requiredTables.filter(
  table => !availableTables.has(table),
);
if (missingTables.length > 0) {
  source.close();
  throw new Error(`Source database is missing: ${missingTables.join(', ')}`);
}

const counts = Object.fromEntries(
  requiredTables.map(table => [
    table,
    source.prepare(`SELECT COUNT(*) AS count FROM ${table}`).pluck().get(),
  ]),
);
const tableCounts = Object.fromEntries(
  additionalTables
    .filter(table => availableTables.has(table))
    .map(table => [
      table,
      source.prepare(`SELECT COUNT(*) AS count FROM ${table}`).pluck().get(),
    ]),
);
source.close();

const packageDirectory = new URL('..', import.meta.url).pathname;
const tempDir = await mkdtemp(join(tmpdir(), 'actual-d1-import-'));
const sqlPath = join(tempDir, 'import.sql');
const importId = randomUUID();

try {
  if (isRemote) {
    await execFileAsync(
      process.execPath,
      ['scripts/backup-d1.mjs', backupPath, '--remote'],
      { cwd: packageDirectory, stdio: 'inherit' },
    );
  }
  await execFileAsync(
    process.execPath,
    [
      'scripts/export-sqlite-to-d1.mjs',
      sourcePath,
      sqlPath,
      `--import-id=${importId}`,
    ],
    { cwd: packageDirectory },
  );

  const sql = await readFile(sqlPath, 'utf8');
  const sourceFingerprint = sql.match(
    /VALUES \('[^']+', '([a-f0-9]{64})', '[a-f0-9]{64}', 'started'\)/,
  )?.[1];
  if (!sourceFingerprint) {
    throw new Error('Generated import is missing its source fingerprint');
  }
  const wranglerArgs = [
    'd1',
    'execute',
    'DB',
    isRemote ? '--remote' : '--local',
    '--file',
    sqlPath,
    '--config',
    'wrangler.jsonc',
  ];
  wranglerArgs.push(...targetArgs);

  await execFileAsync('wrangler', wranglerArgs, {
    cwd: packageDirectory,
    stdio: 'inherit',
  });

  const verificationStatements = [
    `SELECT source_fingerprint, source_content_hash, status FROM import_runs WHERE id = '${importId}'`,
    ...Object.entries(coreTableColumns)
      .filter(([table]) => table !== 'records')
      .map(([table, columns]) => {
        const destination = {
          accounts: 'budget_accounts',
          categoryGroups: 'budget_category_groups',
          categories: 'budget_categories',
          payees: 'budget_payees',
          transactions: 'budget_transactions',
        }[table];
        return `SELECT ${columns.join(', ')} FROM ${destination} ORDER BY id`;
      }),
    `SELECT ${coreTableColumns.records.join(', ')} FROM budget_records ORDER BY table_name, record_key`,
  ];
  const verification = await execFileAsync(
    'wrangler',
    [
      'd1',
      'execute',
      'DB',
      '--config',
      'wrangler.jsonc',
      '--json',
      isRemote ? '--remote' : '--local',
      ...targetArgs,
      '--command',
      verificationStatements.join(';\n'),
    ],
    { cwd: packageDirectory, maxBuffer: 256 * 1024 * 1024 },
  );
  const resultSets = JSON.parse(verification.stdout);
  const importRun = resultSets[0]?.results?.[0];
  if (
    importRun?.source_fingerprint !== sourceFingerprint ||
    importRun?.status !== 'started' ||
    typeof importRun?.source_content_hash !== 'string'
  ) {
    throw new Error('Import source fingerprint verification failed');
  }
  const destinationRows = resultSets
    .slice(1, 6)
    .map(result => result.results ?? []);
  const destinationRecords = resultSets[6]?.results ?? [];
  const [
    destinationAccounts,
    destinationGroups,
    destinationCategories,
    destinationPayees,
    destinationTransactions,
  ] = destinationRows;
  const destinationCounts = {
    accounts: destinationAccounts.length,
    category_groups: destinationGroups.length,
    categories: destinationCategories.length,
    payees: destinationPayees.length,
    transactions: destinationTransactions.length,
  };
  const destinationTableCounts = {};
  for (const record of destinationRecords) {
    const table = String(record.table_name);
    destinationTableCounts[table] = (destinationTableCounts[table] ?? 0) + 1;
  }
  for (const [table, count] of Object.entries(counts)) {
    const expectedCount = Number(count);
    const actualCount = destinationCounts[table] ?? 0;
    if (actualCount !== expectedCount) {
      throw new Error(
        `Import verification failed for ${table}: expected ${expectedCount}, got ${actualCount}`,
      );
    }
  }
  for (const [table, count] of Object.entries(tableCounts)) {
    const expectedCount = Number(count);
    const actualCount = destinationTableCounts[table] ?? 0;
    if (actualCount !== expectedCount) {
      throw new Error(
        `Import verification failed for ${table}: expected ${expectedCount}, got ${actualCount}`,
      );
    }
  }
  validateDestinationRelationships({
    accounts: destinationAccounts,
    categoryGroups: destinationGroups,
    categories: destinationCategories,
    payees: destinationPayees,
    transactions: destinationTransactions,
    records: destinationRecords,
  });
  const destinationHash = destinationBudgetHash({
    accounts: destinationAccounts,
    categoryGroups: destinationGroups,
    categories: destinationCategories,
    payees: destinationPayees,
    transactions: destinationTransactions,
    records: destinationRecords,
  });
  if (destinationHash !== importRun.source_content_hash) {
    throw new Error('Import destination content hash verification failed');
  }
  await execFileAsync(
    'wrangler',
    [
      'd1',
      'execute',
      'DB',
      '--config',
      'wrangler.jsonc',
      isRemote ? '--remote' : '--local',
      ...targetArgs,
      '--command',
      `UPDATE import_runs SET status = 'verified', completed_at = CURRENT_TIMESTAMP,
         destination_content_hash = '${destinationHash}'
       WHERE id = '${importId}' AND status = 'started'`,
    ],
    { cwd: packageDirectory },
  );
  const additionalRowCount = Object.values(tableCounts).reduce(
    (total, count) => total + Number(count),
    0,
  );

  process.stdout.write(
    `Imported ${Number(counts.accounts)} accounts, ${Number(counts.category_groups)} category groups, ` +
      `${Number(counts.categories)} categories, ${Number(counts.payees)} payees, and ` +
      `${Number(counts.transactions)} transactions ` +
      `into ${isRemote ? 'production' : 'local'} D1.\n`,
  );
  process.stdout.write(
    `Preserved ${Number(additionalRowCount)} additional budget rows.\n`,
  );
  process.stdout.write(`Generated SQL size: ${sql.length} bytes\n`);
} finally {
  await rm(tempDir, { recursive: true, force: true });
}

function validateDestinationRelationships({
  accounts,
  categoryGroups,
  categories,
  payees,
  transactions,
  records,
}) {
  const accountIds = new Set(accounts.map(row => row.id));
  const groupIds = new Set(categoryGroups.map(row => row.id));
  const categoryIds = new Set(categories.map(row => row.id));
  const payeeIds = new Set(payees.map(row => row.id));
  const transactionIds = new Set(transactions.map(row => row.id));
  const requireReference = (value, ids, message) => {
    if (value !== null && value !== undefined && !ids.has(value)) {
      throw new Error(`${message}: ${String(value)}`);
    }
  };
  for (const category of categories) {
    requireReference(
      category.category_group_id,
      groupIds,
      'Destination category references a missing category group',
    );
  }
  for (const payee of payees) {
    requireReference(
      payee.transfer_acct,
      accountIds,
      'Destination payee references a missing transfer account',
    );
  }
  for (const transaction of transactions) {
    requireReference(
      transaction.account_id,
      accountIds,
      'Destination transaction references a missing account',
    );
    requireReference(
      transaction.payee_id,
      payeeIds,
      'Destination transaction references a missing payee',
    );
    requireReference(
      transaction.category_id,
      categoryIds,
      'Destination transaction references a missing category',
    );
    requireReference(
      transaction.parent_id,
      transactionIds,
      'Destination transaction references a missing parent transaction',
    );
    requireReference(
      transaction.transferred_id,
      transactionIds,
      'Destination transaction references a missing transfer counterpart',
    );
  }
  for (const record of records) {
    if (
      record.table_name !== 'category_mapping' &&
      record.table_name !== 'payee_mapping'
    ) {
      continue;
    }
    let row;
    try {
      row = JSON.parse(String(record.row_json));
    } catch {
      throw new Error('Destination record is not valid JSON');
    }
    if (record.table_name === 'category_mapping' && row.transferId != null) {
      requireReference(
        row.transferId,
        categoryIds,
        'Destination category mapping references a missing category',
      );
    }
    if (record.table_name === 'payee_mapping' && row.targetId != null) {
      requireReference(
        row.targetId,
        payeeIds,
        'Destination payee mapping references a missing payee',
      );
    }
  }
}
