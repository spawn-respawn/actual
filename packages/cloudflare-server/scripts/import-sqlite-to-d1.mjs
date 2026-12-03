import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { promisify } from 'node:util';

import Database from 'better-sqlite3';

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
    /VALUES \('[^']+', '([a-f0-9]{64})', 'started'\)/,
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
      `SELECT 'accounts' AS table_name, COUNT(*) AS count FROM budget_accounts;
       SELECT 'category_groups' AS table_name, COUNT(*) AS count FROM budget_category_groups;
       SELECT 'categories' AS table_name, COUNT(*) AS count FROM budget_categories;
       SELECT 'payees' AS table_name, COUNT(*) AS count FROM budget_payees;
       SELECT 'transactions' AS table_name, COUNT(*) AS count FROM budget_transactions;
       SELECT table_name, COUNT(*) AS count FROM budget_records GROUP BY table_name;
       SELECT source_fingerprint, status FROM import_runs WHERE id = '${importId}'`,
    ],
    { cwd: packageDirectory },
  );
  const resultSets = JSON.parse(verification.stdout);
  const rows = resultSets.slice(0, 6).flatMap(result => result.results ?? []);
  const importRun = resultSets[6]?.results?.[0];
  if (
    importRun?.source_fingerprint !== sourceFingerprint ||
    importRun?.status !== 'verified'
  ) {
    throw new Error('Import source fingerprint verification failed');
  }
  const destinationCounts = Object.fromEntries(
    rows.map(row => [String(row.table_name), Number(row.count)]),
  );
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
    const actualCount = destinationCounts[table] ?? 0;
    if (actualCount !== expectedCount) {
      throw new Error(
        `Import verification failed for ${table}: expected ${expectedCount}, got ${actualCount}`,
      );
    }
  }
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
