import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';

import { unstable_splitSqlQuery } from 'wrangler';

const execFileAsync = promisify(execFile);
const args = process.argv.slice(2);
const inputArgument = args.find(arg => !arg.startsWith('--'));
const isRemote = args.includes('--remote');
const localState = process.env.ACTUAL_D1_STATE;
const targetArgs = isRemote
  ? ['--env', 'production']
  : localState
    ? ['--persist-to', resolve(localState)]
    : [];

if (
  !inputArgument ||
  args.some(arg => arg !== inputArgument && arg !== '--remote')
) {
  throw new Error(
    'Usage: npm run restore:d1 -- <backup.sql> [--remote]\n' +
      'The required SHA-256 sidecar prevents restoring a changed backup.',
  );
}

const inputPath = resolve(
  new URL('../../..', import.meta.url).pathname,
  inputArgument,
);
const backup = await readFile(inputPath);
const expectedChecksum = (await readFile(`${inputPath}.sha256`, 'utf8')).trim();
const actualChecksum = createHash('sha256').update(backup).digest('hex');
if (expectedChecksum !== actualChecksum) {
  throw new Error('D1 backup checksum verification failed');
}

const temp = isRemote ? null : await mkdtemp(join(tmpdir(), 'actual-restore-'));
try {
  let sqlPath = inputPath;
  if (temp) {
    // Wrangler interleaves schema and data. A local restore needs all parent
    // tables to exist before it can insert into their foreign-key dependents.
    const statements = unstable_splitSqlQuery(backup.toString('utf8'));
    const pragmas = statements.filter(statement =>
      /^PRAGMA\b/i.test(statement),
    );
    const tables = statements.filter(statement =>
      /^CREATE TABLE\b/i.test(statement),
    );
    const rest = statements.filter(
      statement => !/^(PRAGMA|CREATE TABLE)\b/i.test(statement),
    );
    sqlPath = join(temp, 'restore.sql');
    await writeFile(
      sqlPath,
      `${[...pragmas, ...tables, ...rest].join(';\n')};\n`,
      { mode: 0o600 },
    );
  }
  await execFileAsync(
    'wrangler',
    [
      'd1',
      'execute',
      'DB',
      isRemote ? '--remote' : '--local',
      '--file',
      sqlPath,
      '--config',
      'wrangler.jsonc',
      ...targetArgs,
    ],
    { cwd: new URL('..', import.meta.url).pathname },
  );
} finally {
  if (temp) await rm(temp, { recursive: true, force: true });
}
process.stdout.write(
  `Restored verified ${isRemote ? 'remote' : 'local'} D1 backup: ${inputPath}\n`,
);
