// oxlint-disable-next-line actual/no-extraneous-dependencies
import { env } from 'cloudflare:test';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { Env as WorkerEnv } from '../src/index';
import { postOneTimeSchedule, saveSchedule } from '../src/schedule-post';

const DB = (env as unknown as WorkerEnv).DB;

describe('D1 schedules', () => {
  beforeAll(async () => {
    await DB.batch([
      DB.prepare(
        'CREATE TABLE IF NOT EXISTS budget_records (table_name TEXT NOT NULL, record_key TEXT NOT NULL, row_json TEXT NOT NULL, PRIMARY KEY (table_name, record_key))',
      ),
      DB.prepare(
        'CREATE TABLE IF NOT EXISTS budget_revisions (id TEXT PRIMARY KEY, revision INTEGER NOT NULL DEFAULT 0)',
      ),
      DB.prepare(
        'CREATE TABLE IF NOT EXISTS budget_accounts (id TEXT PRIMARY KEY, name TEXT NOT NULL, closed INTEGER NOT NULL DEFAULT 0, tombstone INTEGER NOT NULL DEFAULT 0, offbudget INTEGER NOT NULL DEFAULT 0)',
      ),
      DB.prepare(
        'CREATE TABLE IF NOT EXISTS budget_payees (id TEXT PRIMARY KEY, name TEXT NOT NULL, tombstone INTEGER NOT NULL DEFAULT 0, transfer_acct TEXT)',
      ),
      DB.prepare(
        'CREATE TABLE IF NOT EXISTS budget_transactions (id TEXT PRIMARY KEY, account_id TEXT, payee_id TEXT, amount INTEGER NOT NULL, date INTEGER, schedule TEXT, tombstone INTEGER NOT NULL DEFAULT 0, pending INTEGER NOT NULL DEFAULT 0, cleared INTEGER NOT NULL DEFAULT 1)',
      ),
    ]);
  });

  beforeEach(async () => {
    await DB.batch([
      DB.prepare('DELETE FROM budget_records'),
      DB.prepare('DELETE FROM budget_transactions'),
      DB.prepare('DELETE FROM budget_accounts'),
      DB.prepare('DELETE FROM budget_payees'),
      DB.prepare(
        "INSERT OR REPLACE INTO budget_revisions (id, revision) VALUES ('hosted-budget', 0)",
      ),
      DB.prepare(
        "INSERT OR REPLACE INTO budget_accounts (id, name, offbudget, closed, tombstone) VALUES ('schedule-account', 'Checking', 0, 0, 0)",
      ),
    ]);
  });

  it('creates and edits a schedule rule in D1', async () => {
    const input = {
      name: 'Rent',
      conditions: [
        { field: 'acct', op: 'is', value: 'schedule-account' },
        { field: 'amount', op: 'is', value: -120000 },
        { field: 'date', op: 'is', value: '2026-09-01' },
      ],
    };
    const id = await saveSchedule(DB, input);
    expect(id).toBeTruthy();
    const changedId = await saveSchedule(
      DB,
      { ...input, name: 'Monthly rent' },
      id!,
    );
    expect(changedId).toBe(id);
    const row = await DB.prepare(
      "SELECT json_extract(row_json, '$.name') AS name FROM budget_records WHERE table_name = 'schedules' AND record_key = ?",
    )
      .bind(id)
      .first<{ name: string }>();
    expect(row?.name).toBe('Monthly rent');
  });

  it('advances recurring schedules after posting an occurrence', async () => {
    const id = await saveSchedule(DB, {
      posts_transaction: true,
      conditions: [
        { field: 'acct', op: 'is', value: 'schedule-account' },
        { field: 'amount', op: 'is', value: -120000 },
        {
          field: 'date',
          op: 'is',
          value: { frequency: 'monthly', start: '2026-09-01', interval: 1 },
        },
      ],
    });
    expect(id).toBeTruthy();
    expect(
      await postOneTimeSchedule(DB, id!, new Date('2026-09-01T00:00:00Z')),
    ).toBe(true);
    const row = await DB.prepare(
      "SELECT json_extract(row_json, '$.base_next_date') AS date FROM budget_records WHERE table_name = 'schedules_next_date' AND json_extract(row_json, '$.schedule_id') = ?",
    )
      .bind(id)
      .first<{ date: number }>();
    expect(row?.date).toBe(20261001);
  });

  it('posts an eligible schedule transaction only once', async () => {
    const id = await saveSchedule(DB, {
      posts_transaction: true,
      conditions: [
        { field: 'acct', op: 'is', value: 'schedule-account' },
        { field: 'amount', op: 'is', value: -120000 },
        { field: 'date', op: 'is', value: '2026-09-01' },
      ],
    });
    expect(id).toBeTruthy();
    expect(
      await postOneTimeSchedule(DB, id!, new Date('2026-09-01T00:00:00Z')),
    ).toBe(true);
    expect(
      await postOneTimeSchedule(DB, id!, new Date('2026-09-01T00:00:00Z')),
    ).toBe(false);
    const row = await DB.prepare(
      'SELECT amount, date, schedule FROM budget_transactions WHERE schedule = ?',
    )
      .bind(id)
      .first<{ amount: number; date: number; schedule: string }>();
    expect(row).toEqual({ amount: -120000, date: 20260901, schedule: id });
  });
});
