import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { setTimeout as delay } from 'node:timers/promises';

const args = process.argv.slice(2);
if (args.length > 1 || (args.length && args[0] !== '--dry-run')) {
  throw new Error('Usage: npm run deploy:production [-- --dry-run]');
}
const dryRun = args.includes('--dry-run');
const workspace = '--workspace=@actual-app/cloudflare-server';
const server = 'packages/cloudflare-server';
const config = `${server}/wrangler.astro-production.jsonc`;
const builtConfig = `${server}/dist/astro/server/wrangler.json`;
const state = join(homedir(), '.actual', 'cloudflare', 'actual-budget');
const originFile = join(state, 'production-origin');

function run(command: string, ...args: string[]) {
  execFileSync(command, args, { stdio: 'inherit' });
}

async function productionOrigin() {
  let value = process.env.ACTUAL_PRODUCTION_URL;
  if (!value && existsSync(originFile)) {
    value = readFileSync(originFile, 'utf8').trim();
  }
  if (!value) {
    if (!process.stdin.isTTY) {
      throw new Error(
        'Set ACTUAL_PRODUCTION_URL to the production HTTPS origin',
      );
    }
    const input = createInterface({
      input: process.stdin,
      output: process.stdout,
    });
    try {
      value = await input.question(
        'Production URL (https://budget.example.com): ',
      );
    } finally {
      input.close();
    }
  }
  const url = new URL(value);
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.pathname !== '/' ||
    url.search ||
    url.hash
  ) {
    throw new Error(
      'Expected an HTTPS origin without credentials, path, query or fragment',
    );
  }
  return url.origin;
}

async function checkHealth(origin: string) {
  const endpoint = new URL('/api/health', origin);
  for (let attempt = 1; attempt <= 5; attempt++) {
    try {
      const response = await fetch(endpoint, {
        redirect: 'error',
        signal: AbortSignal.timeout(10000),
      });
      if (
        response.ok &&
        response.headers.get('X-Actual-Cloudflare') === 'true' &&
        (await response.json()).status === 'ok'
      ) {
        process.stdout.write(`Healthy: ${endpoint}\n`);
        return;
      }
    } catch {
      // Allow a short propagation window for the newly published Worker.
    }
    if (attempt < 5) await delay(3000);
  }
  throw new Error(
    `Deployment published, but ${endpoint} failed verification. No rollback was attempted.`,
  );
}

const origin = dryRun ? null : await productionOrigin();
run('npm', 'run', 'check:production', workspace);
run('node', `${server}/scripts/verify-migration-checksums.mjs`);
run('npm', 'run', 'build:browser', '--', '--skip-translations');
run('npm', 'run', 'build:astro-production', workspace);
const deploy = ['deploy', '--config', builtConfig];
// Validate the actual bundle before changing production D1.
run('wrangler', ...deploy, '--dry-run');
if (!origin) {
  process.stdout.write(
    'Dry run complete. Skipped remote backup, migrations, publishing and health check.\n',
  );
} else {
  // D1 exports contain readable financial data. Keep each backup private and
  // outside the checkout, even if the export or a later step fails.
  const backupDir = join(
    state,
    'backups',
    new Date().toISOString().replaceAll(':', '-'),
  );
  mkdirSync(backupDir, { recursive: true, mode: 0o700 });
  const backup = join(backupDir, 'pre-deploy.sql');
  run('npm', 'run', 'backup:d1', workspace, '--', backup, '--remote');
  run(
    'wrangler',
    'd1',
    'migrations',
    'apply',
    'DB',
    '--remote',
    '--config',
    config,
  );
  run('wrangler', ...deploy);
  await checkHealth(origin);
  if (!process.env.ACTUAL_PRODUCTION_URL) {
    writeFileSync(originFile, `${origin}\n`, { mode: 0o600 });
  }
}
