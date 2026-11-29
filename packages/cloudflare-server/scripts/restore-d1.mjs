import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const args = process.argv.slice(2);
const inputArgument = args.find(arg => !arg.startsWith('--'));
const isRemote = args.includes('--remote');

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

const wranglerArgs = [
  'd1',
  'execute',
  'DB',
  isRemote ? '--remote' : '--local',
  '--file',
  inputPath,
  '--config',
  'wrangler.jsonc',
];
if (isRemote) {
  wranglerArgs.push('--env', 'production');
}

await execFileAsync('wrangler', wranglerArgs, {
  cwd: new URL('..', import.meta.url).pathname,
  stdio: 'inherit',
});
process.stdout.write(
  `Restored verified ${isRemote ? 'remote' : 'local'} D1 backup: ${inputPath}\n`,
);
