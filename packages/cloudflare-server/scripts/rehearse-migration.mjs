import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { promisify } from 'node:util';

import { coreTableColumns } from '#server/budget/budget-schema';

import { destinationBudgetHash } from './lib/content-hash.mjs';

const execFileAsync = promisify(execFile);
const packageDirectory = new URL('..', import.meta.url).pathname;
const repositoryRoot = new URL('../../..', import.meta.url).pathname;
const configuredSource = process.argv.slice(2).find(arg => arg !== '--');
const sourcePath = configuredSource
  ? isAbsolute(configuredSource)
    ? configuredSource
    : resolve(repositoryRoot, configuredSource)
  : resolve(repositoryRoot, 'packages/api/mocks/budgets/test-budget/db.sqlite');

const stateDirectory = await mkdtemp(join(tmpdir(), 'actual-rehearsal-state-'));
const restoreDirectory = await mkdtemp(
  join(tmpdir(), 'actual-rehearsal-restore-'),
);
const backupDirectory = await mkdtemp(
  join(tmpdir(), 'actual-rehearsal-backup-'),
);
const exportConfigDirectory = await mkdtemp(
  join(tmpdir(), 'actual-rehearsal-export-config-'),
);
const backupPath = join(backupDirectory, 'pre-cutover.sql');

try {
  await run(
    'wrangler',
    [
      'd1',
      'migrations',
      'apply',
      'DB',
      '--local',
      '--config',
      'wrangler.jsonc',
      '--persist-to',
      stateDirectory,
    ],
    {},
  );
  await run(process.execPath, ['scripts/import-sqlite-to-d1.mjs', sourcePath], {
    env: { ...process.env, ACTUAL_D1_STATE: stateDirectory },
  });
  const imported = await readBudget(stateDirectory);
  const importedRun = await readImportRun(stateDirectory);
  if (
    importedRun?.status !== 'verified' ||
    typeof importedRun.source_content_hash !== 'string' ||
    importedRun.source_content_hash !== importedRun.destination_content_hash
  ) {
    throw new Error('Rehearsal import did not record verified content hashes');
  }

  await mkdir(join(exportConfigDirectory, '.wrangler'), { recursive: true });
  await symlink(stateDirectory, join(exportConfigDirectory, '.wrangler/state'));
  await writeFile(
    join(exportConfigDirectory, 'wrangler.jsonc'),
    JSON.stringify({
      name: 'actual-cloudflare-server',
      compatibility_date: '2026-07-01',
      d1_databases: [
        {
          binding: 'DB',
          database_name: 'actual-cloudflare-server',
          database_id: '00000000-0000-0000-0000-000000000001',
          migrations_dir: join(packageDirectory, 'migrations'),
        },
      ],
    }),
  );
  await run(process.execPath, ['scripts/backup-d1.mjs', backupPath], {
    env: {
      ...process.env,
      ACTUAL_D1_EXPORT_CONFIG: join(exportConfigDirectory, 'wrangler.jsonc'),
    },
  });

  await executeD1(
    stateDirectory,
    `INSERT INTO budget_accounts (id, name) VALUES ('rehearsal-mutation-account', 'Rehearsal mutation');
     UPDATE budget_revisions SET revision = revision + 1 WHERE id = 'hosted-budget';`,
  );
  const mutated = await readBudget(stateDirectory);
  if (mutated.hash === imported.hash || mutated.hasMutation === false) {
    throw new Error('Rehearsal mutation did not change the budget');
  }

  await run(process.execPath, ['scripts/restore-d1.mjs', backupPath], {
    env: {
      ...process.env,
      ACTUAL_D1_STATE: restoreDirectory,
    },
  });
  const restored = await readBudget(restoreDirectory);
  if (restored.hash !== imported.hash) {
    throw new Error('Rehearsal restore content hash does not match the backup');
  }
  if (restored.hasMutation) {
    throw new Error('Rehearsal restore retained the post-backup mutation');
  }
  if (restored.revision !== imported.revision) {
    throw new Error('Rehearsal restore revision does not match the backup');
  }

  process.stdout.write(
    `Rehearsed migration from ${sourcePath}\n` +
      `Verified import hash: ${imported.hash}\n` +
      `Backup: ${backupPath} (+ .sha256)\n` +
      `Restored revision ${restored.revision} with matching content hash in a fresh D1 state.\n`,
  );
} finally {
  await Promise.all([
    rm(stateDirectory, { recursive: true, force: true }),
    rm(restoreDirectory, { recursive: true, force: true }),
    rm(backupDirectory, { recursive: true, force: true }),
    rm(exportConfigDirectory, { recursive: true, force: true }),
  ]);
}

async function readBudget(stateDirectory) {
  const statements = [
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
    "SELECT revision FROM budget_revisions WHERE id = 'hosted-budget'",
    "SELECT id FROM budget_accounts WHERE id = 'rehearsal-mutation-account'",
  ];
  const resultSets = await queryD1(stateDirectory, statements.join(';\n'));
  const rows = resultSets.slice(0, 5).map(result => result.results ?? []);
  const records = resultSets[5]?.results ?? [];
  const revision = resultSets[6]?.results?.[0]?.revision ?? null;
  const hasMutation = (resultSets[7]?.results?.length ?? 0) > 0;
  return {
    hash: destinationBudgetHash({
      accounts: rows[0],
      categoryGroups: rows[1],
      categories: rows[2],
      payees: rows[3],
      transactions: rows[4],
      records,
    }),
    revision,
    hasMutation,
  };
}

async function readImportRun(stateDirectory) {
  const resultSets = await queryD1(
    stateDirectory,
    `SELECT status, source_content_hash, destination_content_hash
     FROM import_runs ORDER BY completed_at DESC, started_at DESC LIMIT 1`,
  );
  return resultSets[0]?.results?.[0] ?? null;
}

async function queryD1(stateDirectory, command) {
  const { stdout } = await run(
    'wrangler',
    [
      'd1',
      'execute',
      'DB',
      '--local',
      '--config',
      'wrangler.jsonc',
      '--persist-to',
      stateDirectory,
      '--json',
      '--command',
      command,
    ],
    { maxBuffer: 256 * 1024 * 1024 },
  );
  return JSON.parse(stdout);
}

async function executeD1(stateDirectory, command) {
  await run('wrangler', [
    'd1',
    'execute',
    'DB',
    '--local',
    '--config',
    'wrangler.jsonc',
    '--persist-to',
    stateDirectory,
    '--command',
    command,
  ]);
}

async function run(command, args, options = {}) {
  const result = await execFileAsync(command, args, {
    cwd: packageDirectory,
    maxBuffer: 256 * 1024 * 1024,
    ...options,
  });
  return result;
}
