// Miniflare provides this virtual module to Worker test files.
// oxlint-disable-next-line actual/no-extraneous-dependencies
import { env } from 'cloudflare:test';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { Env as WorkerEnv } from '../src/index';
import { runOperationalCleanup } from '../src/ops/maintenance';
import { enforceRateLimit } from '../src/ops/rate-limit';

const workerEnv = env as unknown as WorkerEnv;

beforeAll(async () => {
  await workerEnv.DB.batch([
    workerEnv.DB.prepare(
      `CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY, user_name TEXT, display_name TEXT, role TEXT,
        enabled INTEGER, owner INTEGER
      )`,
    ),
    workerEnv.DB.prepare(
      `CREATE TABLE IF NOT EXISTS sessions (
        token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL,
        auth_method TEXT NOT NULL, expires_at INTEGER NOT NULL
      )`,
    ),
    workerEnv.DB.prepare(
      `CREATE TABLE IF NOT EXISTS auth_rate_limits (
        key TEXT PRIMARY KEY, window_start INTEGER NOT NULL,
        attempts INTEGER NOT NULL
      )`,
    ),
    workerEnv.DB.prepare(
      `CREATE TABLE IF NOT EXISTS import_runs (
        id TEXT PRIMARY KEY, source_fingerprint TEXT NOT NULL,
        status TEXT NOT NULL, started_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        completed_at TEXT
      )`,
    ),
    workerEnv.DB.prepare(
      'CREATE TABLE IF NOT EXISTS budget_import_accounts (import_id TEXT, id TEXT)',
    ),
    workerEnv.DB.prepare(
      'CREATE TABLE IF NOT EXISTS budget_import_category_groups (import_id TEXT, id TEXT)',
    ),
    workerEnv.DB.prepare(
      'CREATE TABLE IF NOT EXISTS budget_import_categories (import_id TEXT, id TEXT)',
    ),
    workerEnv.DB.prepare(
      'CREATE TABLE IF NOT EXISTS budget_import_payees (import_id TEXT, id TEXT)',
    ),
    workerEnv.DB.prepare(
      'CREATE TABLE IF NOT EXISTS budget_import_transactions (import_id TEXT, id TEXT)',
    ),
    workerEnv.DB.prepare(
      'CREATE TABLE IF NOT EXISTS budget_import_records (import_id TEXT, id TEXT)',
    ),
    workerEnv.DB.prepare(
      `CREATE TABLE IF NOT EXISTS budget_snapshots (
        id TEXT PRIMARY KEY, file_id TEXT NOT NULL, key TEXT NOT NULL,
        checksum TEXT NOT NULL, revision INTEGER NOT NULL,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      )`,
    ),
  ]);
});

beforeEach(async () => {
  const snapshots = workerEnv.SNAPSHOTS;
  if (!snapshots) throw new Error('SNAPSHOTS test binding is required');
  await workerEnv.DB.batch([
    workerEnv.DB.prepare('DELETE FROM budget_import_records'),
    workerEnv.DB.prepare('DELETE FROM budget_import_transactions'),
    workerEnv.DB.prepare('DELETE FROM budget_import_payees'),
    workerEnv.DB.prepare('DELETE FROM budget_import_categories'),
    workerEnv.DB.prepare('DELETE FROM budget_import_category_groups'),
    workerEnv.DB.prepare('DELETE FROM budget_import_accounts'),
    workerEnv.DB.prepare('DELETE FROM import_runs'),
    workerEnv.DB.prepare('DELETE FROM budget_snapshots'),
    workerEnv.DB.prepare('DELETE FROM auth_rate_limits'),
    workerEnv.DB.prepare('DELETE FROM sessions'),
    workerEnv.DB.prepare('DELETE FROM users'),
  ]);
  for (const object of (await snapshots.list()).objects) {
    await snapshots.delete(object.key);
  }
});

describe('operational cleanup', () => {
  it('removes expired sessions, old rate limits, stale imports, expired snapshots, and orphans', async () => {
    const bucket = workerEnv.SNAPSHOTS;
    if (!bucket) throw new Error('SNAPSHOTS test binding is required');
    const now = Date.now();
    const nowSeconds = Math.floor(now / 1000);
    await workerEnv.DB.batch([
      workerEnv.DB.prepare(
        `INSERT INTO users (id, user_name, display_name, role, enabled, owner)
         VALUES ('owner', '', '', 'ADMIN', 1, 1)`,
      ),
      workerEnv.DB.prepare(
        `INSERT INTO sessions (token_hash, user_id, auth_method, expires_at)
         VALUES ('expired', 'owner', 'password', ?), ('active', 'owner', 'password', -1)`,
      ).bind(nowSeconds - 10),
      workerEnv.DB.prepare(
        `INSERT INTO auth_rate_limits (key, window_start, attempts)
         VALUES ('old', ?, 1), ('recent', ?, 1)`,
      ).bind(nowSeconds - 100000, nowSeconds - 10),
      workerEnv.DB.prepare(
        `INSERT INTO import_runs (id, source_fingerprint, status, started_at)
         VALUES ('stale', 'fp', 'started', '2020-01-01 00:00:00'),
                ('fresh', 'fp', 'started', CURRENT_TIMESTAMP)`,
      ),
      workerEnv.DB.prepare(
        `INSERT INTO budget_import_accounts (import_id, id)
         VALUES ('stale', 'row1'), ('fresh', 'row2')`,
      ),
      workerEnv.DB.prepare(
        `INSERT INTO budget_snapshots (id, file_id, key, checksum, revision, created_at)
         VALUES ('s1', 'hosted-budget', 'budgets/hosted-budget/snapshots/1.json', 'c', 1, '2020-01-01 00:00:01'),
                ('s2', 'hosted-budget', 'budgets/hosted-budget/snapshots/2.json', 'c', 2, '2020-01-01 00:00:02'),
                ('s3', 'hosted-budget', 'budgets/hosted-budget/snapshots/3.json', 'c', 3, '2020-01-01 00:00:03')`,
      ),
    ]);
    await bucket.put('budgets/hosted-budget/snapshots/1.json', 'a');
    await bucket.put('budgets/hosted-budget/snapshots/2.json', 'b');
    await bucket.put('budgets/hosted-budget/snapshots/3.json', 'c');
    await bucket.put('budgets/hosted-budget/snapshots/orphan.json', 'orphan');

    const result = await runOperationalCleanup(
      {
        ...workerEnv,
        SNAPSHOT_RETENTION_DAYS: 1,
        SNAPSHOT_ORPHAN_GRACE_MS: 0,
      },
      now + 1000,
    );
    expect(result).toEqual({
      expiredSessions: 1,
      oldRateLimits: 1,
      failedImports: 1,
      expiredSnapshots: 2,
      orphanSnapshots: 1,
    });
    const sessions = await workerEnv.DB.prepare(
      'SELECT token_hash FROM sessions',
    ).all<{ token_hash: string }>();
    expect(sessions.results).toEqual([{ token_hash: 'active' }]);
    const imports = await workerEnv.DB.prepare(
      'SELECT id, status FROM import_runs ORDER BY id',
    ).all<{ id: string; status: string }>();
    expect(imports.results).toEqual([
      { id: 'fresh', status: 'started' },
      { id: 'stale', status: 'failed' },
    ]);
    const staging = await workerEnv.DB.prepare(
      'SELECT import_id FROM budget_import_accounts',
    ).all<{ import_id: string }>();
    expect(staging.results).toEqual([{ import_id: 'fresh' }]);
    const snapshots = await workerEnv.DB.prepare(
      'SELECT id FROM budget_snapshots',
    ).all<{ id: string }>();
    expect(snapshots.results).toEqual([{ id: 's3' }]);
    const objects = await bucket.list();
    expect(objects.objects.map(object => object.key)).toEqual([
      'budgets/hosted-budget/snapshots/3.json',
    ]);
  });
});

describe('generic rate limiting', () => {
  it('allows up to the limit and rejects further requests in the window', async () => {
    const request = new Request('https://example.com/budget/entities/batch', {
      headers: { 'CF-Connecting-IP': '198.51.100.4' },
    });
    for (let attempt = 0; attempt < 3; attempt++) {
      await expect(
        enforceRateLimit(workerEnv.DB, request, 'mutation', 3, 60),
      ).resolves.toBeNull();
    }
    const limited = await enforceRateLimit(
      workerEnv.DB,
      request,
      'mutation',
      3,
      60,
    );
    expect(limited?.status).toBe(429);
    await expect(limited?.json()).resolves.toEqual({
      status: 'error',
      reason: 'too-many-requests',
    });
  });
});
