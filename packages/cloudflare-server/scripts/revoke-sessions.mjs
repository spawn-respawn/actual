import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const packageDirectory = new URL('..', import.meta.url).pathname;
const args = process.argv.slice(2).filter(arg => arg !== '--');
const isRemote = args.includes('--remote');
const localState = process.env.ACTUAL_D1_STATE;
const targetArgs = isRemote
  ? ['--env', 'production']
  : localState
    ? ['--persist-to', localState]
    : [];

if (args.some(arg => arg !== '--remote')) {
  throw new Error(
    'Usage: npm run revoke:sessions -- [--remote]\n' +
      'Revokes every persisted session so all clients must sign in again.',
  );
}

await execFileAsync(
  'wrangler',
  [
    'd1',
    'execute',
    'DB',
    isRemote ? '--remote' : '--local',
    '--config',
    'wrangler.jsonc',
    ...targetArgs,
    '--command',
    'DELETE FROM sessions; DELETE FROM auth_rate_limits;',
  ],
  { cwd: packageDirectory, stdio: 'inherit' },
);
process.stdout.write(
  `Revoked all sessions in ${isRemote ? 'production' : 'local'} D1.\n`,
);
