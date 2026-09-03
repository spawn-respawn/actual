import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { promisify } from 'node:util';

import Database from 'better-sqlite3';

const execFileAsync = promisify(execFile);
const args = process.argv.slice(2).filter(arg => arg !== '--');
const inputPath = args.find(arg => !arg.startsWith('--'));
const isRemote = args.includes('--remote');

if (!inputPath || args.some(arg => arg !== inputPath && arg !== '--remote')) {
  throw new Error(
    'Usage: yarn import:sqlite <sqlite-file> [--remote]\n' +
      'The default target is the local Wrangler D1 database. --remote targets the production D1 database.',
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
source.close();

const packageDirectory = new URL('..', import.meta.url).pathname;
const tempDir = await mkdtemp(join(tmpdir(), 'actual-d1-import-'));
const sqlPath = join(tempDir, 'import.sql');

try {
  await execFileAsync(
    process.execPath,
    ['scripts/export-sqlite-to-d1.mjs', sourcePath, sqlPath],
    { cwd: packageDirectory },
  );

  const sql = await readFile(sqlPath, 'utf8');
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
  if (isRemote) {
    wranglerArgs.push('--env', 'production');
  }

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
      isRemote ? '--remote' : '--local',
      '--command',
      `SELECT 'accounts' AS table_name, COUNT(*) AS count FROM budget_accounts
       UNION ALL SELECT 'category_groups', COUNT(*) FROM budget_category_groups
       UNION ALL SELECT 'categories', COUNT(*) FROM budget_categories
       UNION ALL SELECT 'payees', COUNT(*) FROM budget_payees
       UNION ALL SELECT 'transactions', COUNT(*) FROM budget_transactions`,
      '--config',
      'wrangler.jsonc',
      '--json',
      ...(isRemote ? ['--env', 'production'] : []),
    ],
    { cwd: packageDirectory },
  );
  const rows = JSON.parse(verification.stdout)[0]?.results ?? [];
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

  process.stdout.write(
    `Imported ${Number(counts.accounts)} accounts, ${Number(counts.category_groups)} category groups, ` +
      `${Number(counts.categories)} categories, ${Number(counts.payees)} payees, and ` +
      `${Number(counts.transactions)} transactions ` +
      `into ${isRemote ? 'production' : 'local'} D1.\n`,
  );
  process.stdout.write(`Generated SQL size: ${sql.length} bytes\n`);
} finally {
  await rm(tempDir, { recursive: true, force: true });
}
