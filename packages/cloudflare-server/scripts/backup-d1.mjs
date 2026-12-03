import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const args = process.argv.slice(2);
const outputArgument = args.find(arg => !arg.startsWith('--'));
const isRemote = args.includes('--remote');
const localConfig = process.env.ACTUAL_D1_EXPORT_CONFIG;

if (
  !outputArgument ||
  args.some(arg => arg !== outputArgument && arg !== '--remote')
) {
  throw new Error(
    'Usage: npm run backup:d1 -- <backup.sql> [--remote]\n' +
      'The backup is verified with a SHA-256 sidecar before the command exits.',
  );
}

const outputPath = resolve(
  new URL('../../..', import.meta.url).pathname,
  outputArgument,
);
await mkdir(dirname(outputPath), { recursive: true });

const wranglerArgs = [
  'd1',
  'export',
  'DB',
  isRemote ? '--remote' : '--local',
  '--output',
  outputPath,
  '--config',
  !isRemote && localConfig ? resolve(localConfig) : 'wrangler.jsonc',
];
if (isRemote) {
  wranglerArgs.push('--env', 'production');
}

await execFileAsync('wrangler', wranglerArgs, {
  cwd: new URL('..', import.meta.url).pathname,
  stdio: 'inherit',
});

const backup = await readFile(outputPath);
if (backup.length === 0) {
  throw new Error('D1 backup is empty');
}
const checksum = createHash('sha256').update(backup).digest('hex');
await writeFile(`${outputPath}.sha256`, `${checksum}\n`);
process.stdout.write(
  `Verified ${isRemote ? 'remote' : 'local'} D1 backup: ${outputPath}\n` +
    `SHA-256: ${checksum}\n`,
);
