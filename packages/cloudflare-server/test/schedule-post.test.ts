// oxlint-disable-next-line actual/no-extraneous-dependencies
import { env } from 'cloudflare:test';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  catchUpSchedules,
  changeScheduleOccurrence,
  postOneTimeSchedule,
  saveSchedule,
  skipScheduleOccurrence,
} from '../src/budget/schedule-post';
import { planScheduledSplits } from '../src/budget/schedule-splits';
import type { Env as WorkerEnv } from '../src/index';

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
        'CREATE TABLE IF NOT EXISTS budget_categories (id TEXT PRIMARY KEY, tombstone INTEGER NOT NULL DEFAULT 0)',
      ),
      DB.prepare(
        'CREATE TABLE IF NOT EXISTS budget_transactions (id TEXT PRIMARY KEY, account_id TEXT, payee_id TEXT, amount INTEGER NOT NULL, date INTEGER, schedule TEXT, tombstone INTEGER NOT NULL DEFAULT 0, pending INTEGER NOT NULL DEFAULT 0, cleared INTEGER NOT NULL DEFAULT 1, transferred_id TEXT, is_parent INTEGER, is_child INTEGER, parent_id TEXT, category_id TEXT, notes TEXT, sort_order REAL)',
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

  it('restarts a completed schedule and posts its next occurrence today', async () => {
    const today = new Date('2026-08-01T12:00:00Z');
    const id = await saveSchedule(
      DB,
      {
        conditions: [
          { field: 'acct', op: 'is', value: 'schedule-account' },
          { field: 'amount', op: 'is', value: -1500 },
          {
            field: 'date',
            op: 'is',
            value: { frequency: 'monthly', start: '2026-09-01' },
          },
        ],
      },
      undefined,
      today,
    );
    if (!id) throw new Error('Expected a schedule ID');
    expect(await skipScheduleOccurrence(DB, id)).toBe(true);
    await DB.prepare(
      "UPDATE budget_records SET row_json = json_set(row_json, '$.completed', 1) WHERE table_name = 'schedules' AND record_key = ?",
    )
      .bind(id)
      .run();
    expect(await changeScheduleOccurrence(DB, id, 'restart', today)).toBe(true);
    expect(await postOneTimeSchedule(DB, id, today, false, true)).toBe(true);
    expect(await postOneTimeSchedule(DB, id, today, false, true)).toBe(false);
    expect(await postOneTimeSchedule(DB, id, today)).toBe(true);
    expect(
      (
        await DB.prepare(
          'SELECT date FROM budget_transactions ORDER BY date',
        ).all()
      ).results,
    ).toEqual([{ date: 20260801 }, { date: 20261001 }]);
  });

  it('posts linked transfer legs together and leaves closed destinations untouched', async () => {
    await DB.batch([
      DB.prepare(
        "INSERT INTO budget_accounts (id, name, closed) VALUES ('savings', 'Savings', 1)",
      ),
      DB.prepare(
        "INSERT INTO budget_payees (id, name, transfer_acct) VALUES ('to-savings', '', 'savings'), ('to-checking', '', 'schedule-account')",
      ),
    ]);
    const id = await saveSchedule(DB, {
      conditions: [
        { field: 'acct', op: 'is', value: 'schedule-account' },
        { field: 'payee', op: 'is', value: 'to-savings' },
        { field: 'amount', op: 'is', value: -1500 },
        { field: 'date', op: 'is', value: '2026-09-01' },
      ],
    });
    if (!id) throw new Error('Expected a schedule ID');
    expect(await postOneTimeSchedule(DB, id)).toBe(false);
    expect(
      (await DB.prepare('SELECT id FROM budget_transactions').all()).results,
    ).toEqual([]);
    await DB.prepare(
      "UPDATE budget_accounts SET closed = 0 WHERE id = 'savings'",
    ).run();
    expect(await postOneTimeSchedule(DB, id)).toBe(true);
    const pair =
      await DB.prepare(`SELECT a.amount, b.amount AS counterpart, b.account_id AS destination
      FROM budget_transactions a JOIN budget_transactions b ON a.transferred_id = b.id AND b.transferred_id = a.id
      WHERE a.schedule = ?`)
        .bind(id)
        .first();
    expect(pair).toEqual({
      amount: -1500,
      counterpart: 1500,
      destination: 'savings',
    });
  });

  it('posts a balanced fixed-amount split as a parent and two children', async () => {
    const id = await saveSchedule(DB, {
      conditions: [
        { field: 'acct', op: 'is', value: 'schedule-account' },
        { field: 'amount', op: 'is', value: -1500 },
        { field: 'date', op: 'is', value: '2026-09-01' },
      ],
    });
    if (!id) throw new Error('Expected a schedule ID');
    const actions = [
      { op: 'link-schedule', value: id },
      ...[-1000, -500].map((value, index) => ({
        op: 'set-split-amount',
        value,
        options: { method: 'fixed-amount', splitIndex: index + 1 },
      })),
    ];
    await DB.prepare(
      "UPDATE budget_records SET row_json = json_set(row_json, '$.actions', json(?)) WHERE table_name = 'rules'",
    )
      .bind(JSON.stringify(actions))
      .run();
    expect(await postOneTimeSchedule(DB, id)).toBe(true);
    const children =
      await DB.prepare(`SELECT c.amount FROM budget_transactions c JOIN budget_transactions p ON p.id = c.parent_id
      WHERE p.schedule = ? AND p.is_parent = 1 AND c.is_child = 1 ORDER BY c.amount`)
        .bind(id)
        .all();
    expect(children.results).toEqual([{ amount: -1000 }, { amount: -500 }]);
  });

  it('posts formula-based splits as a parent and two children', async () => {
    const id = await saveSchedule(DB, {
      conditions: [
        { field: 'acct', op: 'is', value: 'schedule-account' },
        { field: 'amount', op: 'is', value: -1500 },
        { field: 'date', op: 'is', value: '2026-09-01' },
      ],
    });
    if (!id) throw new Error('Expected a schedule ID');
    const actions = [
      { op: 'link-schedule', value: id },
      {
        op: 'set-split-amount',
        options: {
          method: 'formula',
          formula: '=INTEGER_TO_AMOUNT(parent_amount) * 0.5',
          splitIndex: 1,
        },
      },
      {
        op: 'set-split-amount',
        options: { method: 'remainder', splitIndex: 2 },
      },
    ];
    await DB.prepare(
      "UPDATE budget_records SET row_json = json_set(row_json, '$.actions', json(?)) WHERE table_name = 'rules'",
    )
      .bind(JSON.stringify(actions))
      .run();
    expect(await postOneTimeSchedule(DB, id)).toBe(true);
    const children =
      await DB.prepare(`SELECT c.amount FROM budget_transactions c JOIN budget_transactions p ON p.id = c.parent_id
      WHERE p.schedule = ? AND p.is_parent = 1 AND c.is_child = 1 ORDER BY c.amount`)
        .bind(id)
        .all();
    expect(children.results).toEqual([{ amount: -750 }, { amount: -750 }]);
  });

  it('posts fixed-percent and remainder splits with rounding', () => {
    expect(
      planScheduledSplits(
        [
          { op: 'link-schedule', value: 'schedule-1' },
          {
            op: 'set-split-amount',
            value: -300,
            options: { method: 'fixed-amount', splitIndex: 1 },
          },
          {
            op: 'set-split-amount',
            value: 50,
            options: { method: 'fixed-percent', splitIndex: 2 },
          },
          {
            op: 'set-split-amount',
            options: { method: 'remainder', splitIndex: 3 },
          },
        ],
        'schedule-1',
        -1500,
      )?.map(split => split.amount),
    ).toEqual([-300, -600, -600]);
    expect(
      planScheduledSplits(
        [1, 2, 3].map(splitIndex => ({
          op: 'set-split-amount',
          options: { method: 'remainder', splitIndex },
        })),
        'schedule-1',
        -100,
      )?.map(split => split.amount),
    ).toEqual([-33, -33, -34]);
    expect(
      planScheduledSplits(
        [
          {
            op: 'set-split-amount',
            options: {
              method: 'formula',
              formula: '=-10',
              splitIndex: 1,
            },
          },
          {
            op: 'set-split-amount',
            options: { method: 'remainder', splitIndex: 2 },
          },
        ],
        'schedule-1',
        -1500,
      )?.map(split => split.amount),
    ).toEqual([-1000, -500]);
    expect(
      planScheduledSplits(
        [
          {
            op: 'set-split-amount',
            options: {
              method: 'formula',
              formula: '=1/0',
              splitIndex: 1,
            },
          },
          {
            op: 'set-split-amount',
            options: { method: 'remainder', splitIndex: 2 },
          },
        ],
        'schedule-1',
        -1500,
      ),
    ).toBeNull();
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

  it('skips a due occurrence without posting it during catch-up', async () => {
    const today = new Date('2026-09-01T00:00:00Z');
    const id = await saveSchedule(
      DB,
      {
        posts_transaction: true,
        conditions: [
          { field: 'acct', op: 'is', value: 'schedule-account' },
          { field: 'amount', op: 'is', value: -1500 },
          {
            field: 'date',
            op: 'is',
            value: { frequency: 'monthly', start: '2026-09-01' },
          },
        ],
      },
      undefined,
      today,
    );
    if (!id) {
      throw new Error('Expected a schedule ID');
    }
    expect(await skipScheduleOccurrence(DB, id)).toBe(true);
    await catchUpSchedules(DB, today);
    expect(
      (await DB.prepare('SELECT date FROM budget_transactions').all()).results,
    ).toEqual([]);
    await catchUpSchedules(DB, new Date('2026-10-01T00:00:00Z'));
    expect(
      (await DB.prepare('SELECT date FROM budget_transactions').all()).results,
    ).toEqual([{ date: 20261001 }]);
  });

  it('advances recurring schedules after posting an occurrence', async () => {
    const id = await saveSchedule(
      DB,
      {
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
      },
      undefined,
      new Date('2026-09-01T00:00:00Z'),
    );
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

  it('catches up Last Saturday shifted to Friday without posting duplicates', async () => {
    const id = await saveSchedule(
      DB,
      {
        posts_transaction: true,
        conditions: [
          { field: 'acct', op: 'is', value: 'schedule-account' },
          {
            field: 'amount',
            op: 'isbetween',
            value: { num1: -400, num2: -200 },
          },
          {
            field: 'date',
            op: 'is',
            value: {
              frequency: 'monthly',
              start: '2026-09-01',
              patterns: [{ type: 'SA', value: -1 }],
              skipWeekend: true,
              weekendSolveMode: 'before',
              endMode: 'after_n_occurrences',
              endOccurrences: 3,
            },
          },
        ],
      },
      undefined,
      new Date('2026-09-01T00:00:00Z'),
    );
    expect(id).toBeTruthy();
    const posted = async () =>
      (
        await DB.prepare(
          'SELECT date, amount FROM budget_transactions WHERE schedule = ? ORDER BY date',
        )
          .bind(id)
          .all()
      ).results;

    const cutoff = new Date('2026-11-01T12:00:00Z');
    await catchUpSchedules(DB, cutoff);
    await catchUpSchedules(DB, cutoff);
    expect(await posted()).toEqual([
      { date: 20260925, amount: -300 },
      { date: 20261030, amount: -300 },
    ]);
    await catchUpSchedules(DB, new Date('2027-01-01T12:00:00Z'));
    expect(await posted()).toEqual([
      { date: 20260925, amount: -300 },
      { date: 20261030, amount: -300 },
      { date: 20261127, amount: -300 },
    ]);
    expect(await postOneTimeSchedule(DB, id!)).toBe(false);
  });

  it('caps posts per catch-up and gives later schedules a turn', async () => {
    const today = new Date('2026-09-15T00:00:00Z');
    const saveDaily = (start: string, amount: number) =>
      saveSchedule(
        DB,
        {
          posts_transaction: true,
          conditions: [
            { field: 'acct', op: 'is', value: 'schedule-account' },
            { field: 'amount', op: 'is', value: amount },
            { field: 'date', op: 'is', value: { frequency: 'daily', start } },
          ],
        },
        undefined,
        new Date('2026-09-01T00:00:00Z'),
      );

    const first = await saveDaily('2026-09-01', -100);
    const second = await saveDaily('2026-09-02', -200);
    expect(first).toBeTruthy();
    expect(second).toBeTruthy();

    await catchUpSchedules(DB, today);

    const { results } = await DB.prepare(
      'SELECT schedule, count(*) AS count FROM budget_transactions GROUP BY schedule',
    ).all();
    expect(results).toHaveLength(2);
    expect(results).toContainEqual({ schedule: first, count: 4 });
    expect(results).toContainEqual({ schedule: second, count: 4 });
  });

  it('rolls back a recurring post if advancing the next date fails', async () => {
    const id = await saveSchedule(DB, {
      posts_transaction: true,
      conditions: [
        { field: 'account', op: 'is', value: 'schedule-account' },
        { field: 'amount', op: 'is', value: -120000 },
        {
          field: 'date',
          op: 'is',
          value: { frequency: 'monthly', start: '2026-09-01' },
        },
      ],
    });
    expect(id).toBeTruthy();
    await DB.prepare(`CREATE TRIGGER fail_schedule_advance BEFORE UPDATE ON budget_records
      WHEN OLD.table_name = 'schedules_next_date'
      BEGIN SELECT RAISE(ABORT, 'advance failed'); END`).run();
    try {
      await expect(
        postOneTimeSchedule(DB, id!, new Date('2026-09-01T00:00:00Z')),
      ).rejects.toThrow('advance failed');
      expect(
        await DB.prepare(
          'SELECT count(*) AS count FROM budget_transactions WHERE schedule = ?',
        )
          .bind(id)
          .first('count'),
      ).toBe(0);
    } finally {
      await DB.prepare('DROP TRIGGER fail_schedule_advance').run();
    }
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
