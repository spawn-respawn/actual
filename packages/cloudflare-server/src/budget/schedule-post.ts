import {
  recurConfigToRSchedule,
  RSchedule,
} from '@actual-app/core/shared/schedule-recurrence';
import type { RecurConfig } from '@actual-app/core/types/schedule-recurrence';
import { Effect, Option, Queue, Schedule } from 'effect';

import { parseLedgerDate } from '#server/budget/ledger-transfers';
import { planScheduledSplits } from '#server/budget/schedule-splits';

type ScheduleCondition = { field: string; op: string; value: unknown };

function ledgerDay(date: Date) {
  return Number(date.toISOString().slice(0, 10).replaceAll('-', ''));
}

export function nextOccurrence(
  value: unknown,
  onOrAfter: number,
): number | null {
  if (typeof value === 'string') return parseLedgerDate(value);
  if (!value || typeof value !== 'object') return null;
  const config = value as RecurConfig;
  if (
    !['daily', 'weekly', 'monthly', 'yearly'].includes(config.frequency) ||
    typeof config.start !== 'string' ||
    !parseLedgerDate(config.start) ||
    (config.interval != null &&
      (!Number.isSafeInteger(config.interval) ||
        config.interval < 1 ||
        config.interval > 1000)) ||
    (config.endMode === 'on_date' &&
      (typeof config.endDate !== 'string' ||
        !parseLedgerDate(config.endDate))) ||
    (config.endMode === 'after_n_occurrences' &&
      (!Number.isSafeInteger(config.endOccurrences) ||
        !config.endOccurrences ||
        config.endOccurrences < 1 ||
        config.endOccurrences > 10000)) ||
    (config.patterns != null &&
      (!Array.isArray(config.patterns) ||
        config.patterns.length > 64 ||
        config.patterns.some(
          pattern =>
            !pattern ||
            !['day', 'SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'].includes(
              pattern.type,
            ) ||
            !Number.isInteger(pattern.value) ||
            pattern.value === 0 ||
            Math.abs(pattern.value) > (pattern.type === 'day' ? 31 : 5),
        ))) ||
    (config.skipWeekend &&
      !['before', 'after'].includes(config.weekendSolveMode ?? ''))
  ) {
    return null;
  }

  const day = String(onOrAfter);
  const start = new Date(
    `${day.slice(0, 4)}-${day.slice(4, 6)}-${day.slice(6)}T00:00:00`,
  );
  if (config.skipWeekend) start.setDate(start.getDate() - 2);
  try {
    const recurrence = new RSchedule({
      rrules: recurConfigToRSchedule(config),
    });
    for (const occurrence of recurrence
      .occurrences({ start, take: 7 })
      .toArray()) {
      const date = new Date(occurrence.date);
      const weekday = date.getDay();
      if (config.skipWeekend && (weekday === 0 || weekday === 6)) {
        date.setDate(
          date.getDate() +
            (config.weekendSolveMode === 'before'
              ? weekday === 6
                ? -1
                : -2
              : weekday === 6
                ? 2
                : 1),
        );
      }
      const result =
        date.getFullYear() * 10000 +
        (date.getMonth() + 1) * 100 +
        date.getDate();
      if (result >= onOrAfter && result <= 99991231) return result;
    }
  } catch {
    return null;
  }
  return null;
}

export function previewScheduleDates(
  config: unknown,
  count: unknown,
  today = new Date(),
) {
  if (
    typeof count !== 'number' ||
    !Number.isInteger(count) ||
    count < 1 ||
    count > 12 ||
    !config ||
    typeof config !== 'object'
  ) {
    return null;
  }
  const dates: string[] = [];
  let day = ledgerDay(today);
  for (let index = 0; index < count; index++) {
    const next = nextOccurrence(config, day);
    if (!next) break;
    const iso = String(next).replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3');
    dates.push(iso);
    const following = new Date(`${iso}T00:00:00Z`);
    following.setUTCDate(following.getUTCDate() + 1);
    day = ledgerDay(following);
  }
  return dates;
}

export async function saveSchedule(
  db: D1Database,
  input: Record<string, unknown>,
  id?: string,
  today = new Date(),
) {
  const conditions = input.conditions;
  if (
    !Array.isArray(conditions) ||
    conditions.length > 32 ||
    conditions.some(condition => !condition || typeof condition !== 'object')
  ) {
    return null;
  }
  const parsed = conditions as ScheduleCondition[];
  if (
    parsed.some(
      ({ field, op }) =>
        !['date', 'account', 'acct', 'amount', 'payee', 'description'].includes(
          field,
        ) || !['is', 'isapprox', 'isbetween'].includes(op),
    )
  ) {
    return null;
  }
  const dateCondition = parsed.find(condition => condition.field === 'date');
  const initialDate = nextOccurrence(dateCondition?.value, ledgerDay(today));
  const revision = await db
    .prepare("SELECT revision FROM budget_revisions WHERE id = 'hosted-budget'")
    .first<number>('revision');
  if (revision === null) return null;
  const account = parsed.find(
    condition => condition.field === 'account' || condition.field === 'acct',
  )?.value;
  if (typeof account !== 'string' || account.length > 256) return null;
  const amount = parsed.find(condition => condition.field === 'amount')?.value;
  const amountCondition = parsed.find(
    condition => condition.field === 'amount',
  );
  const isValidAmount = (value: unknown) =>
    typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    Math.abs(value) <= 999999999999;
  if (amountCondition?.op === 'isbetween') {
    const range = amount as { num1?: unknown; num2?: unknown } | null;
    if (!range || !isValidAmount(range.num1) || !isValidAmount(range.num2)) {
      return null;
    }
  } else if (!isValidAmount(amount)) {
    return null;
  }
  const existing = id
    ? await db
        .prepare(
          "SELECT row_json FROM budget_records WHERE table_name = 'schedules' AND record_key = ? AND coalesce(json_extract(row_json, '$.tombstone'), 0) = 0",
        )
        .bind(id)
        .first<{ row_json: string }>()
    : null;
  const scheduleId = id ?? crypto.randomUUID();
  const oldDate = await db
    .prepare(
      "SELECT row_json FROM budget_records WHERE table_name = 'schedules_next_date' AND json_extract(row_json, '$.schedule_id') = ? AND coalesce(json_extract(row_json, '$.tombstone'), 0) = 0",
    )
    .bind(scheduleId)
    .first<{ row_json: string }>();
  let existingSchedule: Record<string, unknown> = {};
  let priorDate: Record<string, unknown> = {};
  let priorConditions: ScheduleCondition[] = [];
  let priorActions: unknown[] | undefined;
  try {
    if (existing) existingSchedule = JSON.parse(existing.row_json);
    if (oldDate) priorDate = JSON.parse(oldDate.row_json);
    if (typeof existingSchedule.rule === 'string') {
      const saved = await db
        .prepare(
          "SELECT row_json FROM budget_records WHERE table_name = 'rules' AND record_key = ?",
        )
        .bind(existingSchedule.rule)
        .first<string>('row_json');
      if (saved) {
        const rule = JSON.parse(saved);
        priorConditions =
          typeof rule.conditions === 'string'
            ? JSON.parse(rule.conditions)
            : (rule.conditions ?? []);
        const actions: unknown =
          typeof rule.actions === 'string'
            ? JSON.parse(rule.actions)
            : rule.actions;
        if (Array.isArray(actions)) priorActions = actions;
      }
    }
  } catch {
    return null;
  }
  const ruleId =
    typeof existingSchedule.rule === 'string'
      ? existingSchedule.rule
      : crypto.randomUUID();
  const previousDate = priorConditions.find(
    condition => condition.field === 'date',
  );
  const preserveDate =
    oldDate &&
    previousDate?.op === dateCondition?.op &&
    JSON.stringify(previousDate?.value) ===
      JSON.stringify(dateCondition?.value) &&
    !input.resetNextDate;
  if (!preserveDate && !initialDate) return null;
  const schedule = {
    ...existingSchedule,
    ...(typeof input.name === 'string'
      ? { name: input.name.trim().slice(0, 100) || null }
      : {}),
    id: scheduleId,
    rule: ruleId,
    completed: preserveDate ? Boolean(existingSchedule.completed) : false,
    posts_transaction:
      input.posts_transaction === undefined
        ? Boolean(existingSchedule.posts_transaction)
        : input.posts_transaction === true,
    custom_upcoming_length:
      typeof input.custom_upcoming_length === 'string'
        ? input.custom_upcoming_length
        : null,
    tombstone: false,
  };
  const rule = {
    id: ruleId,
    stage: null,
    conditionsOp: 'and',
    conditions: parsed,
    actions: priorActions ?? [{ op: 'link-schedule', value: scheduleId }],
    tombstone: false,
  };
  const now = Date.now();
  const next = preserveDate
    ? priorDate
    : {
        ...priorDate,
        id:
          typeof priorDate.id === 'string' ? priorDate.id : crypto.randomUUID(),
        schedule_id: scheduleId,
        local_next_date: initialDate,
        base_next_date: initialDate,
        local_next_date_ts: now,
        base_next_date_ts: now,
        tombstone: false,
      };
  const paths = Object.fromEntries(
    ['payee', 'account', 'amount', 'date'].map(field => [
      field,
      (() => {
        const index = parsed.findIndex(c =>
          [
            field,
            ...(field === 'payee'
              ? ['description']
              : field === 'account'
                ? ['acct']
                : []),
          ].includes(c.field),
        );
        return index < 0 ? null : `$[${index}]`;
      })(),
    ]),
  );
  const results = await db.batch([
    ...[
      ['rules', ruleId, rule],
      ['schedules', scheduleId, schedule],
      ['schedules_next_date', next.id, next],
      [
        'schedules_json_paths',
        scheduleId,
        { schedule_id: scheduleId, ...paths },
      ],
    ].map(([table, key, value]) =>
      db
        .prepare(
          `INSERT OR REPLACE INTO budget_records (table_name, record_key, row_json) SELECT ?, ?, ?
          WHERE EXISTS (SELECT 1 FROM budget_revisions WHERE id = 'hosted-budget' AND revision = ?)`,
        )
        .bind(table, key, JSON.stringify(value), revision),
    ),
    db
      .prepare(
        "UPDATE budget_revisions SET revision = revision + 1 WHERE id = 'hosted-budget' AND revision = ?",
      )
      .bind(revision),
  ]);
  return results.at(-1)?.meta.changes === 1 ? scheduleId : null;
}

function readOccurrence(
  db: D1Database,
  id: string,
  automatic = false,
  allowCompleted = false,
) {
  return db
    .prepare(`SELECT r.row_json AS rule, v.revision,
      CASE WHEN json_extract(n.row_json, '$.local_next_date_ts') = json_extract(n.row_json, '$.base_next_date_ts')
      THEN json_extract(n.row_json, '$.local_next_date') ELSE json_extract(n.row_json, '$.base_next_date') END AS next_date
    FROM budget_records s JOIN budget_records r ON r.table_name = 'rules'
      AND r.record_key = json_extract(s.row_json, '$.rule')
    JOIN budget_records n ON n.table_name = 'schedules_next_date'
      AND json_extract(n.row_json, '$.schedule_id') = s.record_key
      AND coalesce(json_extract(n.row_json, '$.tombstone'), 0) = 0
    JOIN budget_revisions v ON v.id = 'hosted-budget'
    WHERE s.table_name = 'schedules' AND s.record_key = ?1
      AND (?2 = 0 OR json_extract(s.row_json, '$.posts_transaction') = 1)
      AND (?3 = 1 OR coalesce(json_extract(s.row_json, '$.completed'), 0) = 0)
      AND coalesce(json_extract(s.row_json, '$.tombstone'), 0) = 0
      AND coalesce(json_extract(r.row_json, '$.tombstone'), 0) = 0`)
    .bind(id, Number(automatic), Number(allowCompleted))
    .first<{ rule: string; revision: number; next_date: number }>();
}

export async function changeScheduleOccurrence(
  db: D1Database,
  id: string,
  action: 'skip' | 'restart',
  today = new Date(),
) {
  const restart = action === 'restart';
  const row = await readOccurrence(db, id, false, restart);
  if (!row) return false;

  let config: unknown;
  try {
    const rule = JSON.parse(row.rule);
    const conditions =
      typeof rule.conditions === 'string'
        ? JSON.parse(rule.conditions)
        : rule.conditions;
    config = Array.isArray(conditions)
      ? conditions.find(condition => condition?.field === 'date')?.value
      : null;
  } catch {
    return false;
  }
  if (!restart && (!config || typeof config !== 'object')) return false;

  const day = String(row.next_date);
  const following = new Date(
    `${day.slice(0, 4)}-${day.slice(4, 6)}-${day.slice(6)}T00:00:00Z`,
  );
  if (!restart) {
    if (
      !Number.isFinite(following.getTime()) ||
      ledgerDay(following) !== row.next_date
    ) {
      return false;
    }
    following.setUTCDate(following.getUTCDate() + 1);
  }
  const next = nextOccurrence(config, ledgerDay(restart ? today : following));
  if (next === null) return false;

  const [updated] = await db.batch([
    db
      .prepare(`UPDATE budget_records SET row_json = json_set(row_json,
      '$.base_next_date', ?1, '$.local_next_date', ?1, '$.base_next_date_ts', ?4, '$.local_next_date_ts', ?4)
      WHERE table_name = 'schedules_next_date' AND json_extract(row_json, '$.schedule_id') = ?2
        AND coalesce(json_extract(row_json, '$.tombstone'), 0) = 0
        AND EXISTS (SELECT 1 FROM budget_revisions WHERE id = 'hosted-budget' AND revision = ?3)`)
      .bind(next, id, row.revision, Date.now()),
    db
      .prepare(`UPDATE budget_records SET row_json = json_set(row_json, '$.completed', 0)
      WHERE table_name = 'schedules' AND record_key = ?1 AND changes() > 0`)
      .bind(id),
    db.prepare(
      "UPDATE budget_revisions SET revision = revision + 1 WHERE id = 'hosted-budget' AND changes() > 0",
    ),
  ]);
  return updated.meta.changes > 0;
}

export function skipScheduleOccurrence(db: D1Database, id: string) {
  return changeScheduleOccurrence(db, id, 'skip');
}

export async function postOneTimeSchedule(
  db: D1Database,
  id: string,
  today = new Date(),
  automatic = false,
  postToday = false,
) {
  const row = await readOccurrence(db, id, automatic);
  if (!row) return false;
  let conditions: ScheduleCondition[];
  let actions: unknown;
  try {
    const rule = JSON.parse(row.rule);
    actions =
      typeof rule.actions === 'string'
        ? JSON.parse(rule.actions)
        : rule.actions;
    const input =
      typeof rule.conditions === 'string'
        ? JSON.parse(rule.conditions)
        : rule.conditions;
    if (
      !Array.isArray(input) ||
      input.some(condition => !condition || typeof condition !== 'object')
    ) {
      return false;
    }
    conditions = input;
  } catch {
    return false;
  }
  if (
    conditions.some(
      ({ field, op }) =>
        !['date', 'account', 'acct', 'amount', 'payee', 'description'].includes(
          field,
        ) || !['is', 'isapprox', 'isbetween'].includes(op),
    )
  ) {
    return false;
  }
  const dateCondition = conditions.find(c => c.field === 'date');
  const date = row.next_date;
  const day = String(date);
  const followingDay = new Date(
    `${day.slice(0, 4)}-${day.slice(4, 6)}-${day.slice(6)}T00:00:00Z`,
  );
  if (
    !dateCondition ||
    isNaN(followingDay.getTime()) ||
    ledgerDay(followingDay) !== date ||
    (automatic && date > ledgerDay(today))
  ) {
    return false;
  }
  const account = conditions.find(
    c => c.field === 'account' || c.field === 'acct',
  )?.value;
  const amountCondition = conditions.find(c => c.field === 'amount');
  let amount = amountCondition?.value;
  if (
    amountCondition?.op === 'isbetween' &&
    amount &&
    typeof amount === 'object'
  ) {
    const { num1, num2 } = amount as Record<string, unknown>;
    if (
      typeof num1 === 'number' &&
      typeof num2 === 'number' &&
      Number.isSafeInteger(num1) &&
      Number.isSafeInteger(num2)
    ) {
      amount = Math.round((num1 + num2) / 2);
    }
  }
  const payee =
    conditions.find(c => c.field === 'payee' || c.field === 'description')
      ?.value || null;
  if (
    typeof account !== 'string' ||
    typeof amount !== 'number' ||
    !Number.isSafeInteger(amount) ||
    Math.abs(amount) > 999999999999 ||
    (payee !== null && typeof payee !== 'string')
  ) {
    return false;
  }

  const postingDate = postToday ? ledgerDay(today) : date;
  const postingDay = String(postingDate);
  const splits = planScheduledSplits(actions, id, amount, {
    account,
    payee,
    date: `${postingDay.slice(0, 4)}-${postingDay.slice(4, 6)}-${postingDay.slice(6, 8)}`,
  });
  if (!splits) return false;
  followingDay.setUTCDate(followingDay.getUTCDate() + 1);
  const nextDate =
    typeof dateCondition.value === 'object'
      ? nextOccurrence(dateCondition.value, ledgerDay(followingDay))
      : null;
  // On catch-up, a previously linked transaction can satisfy this occurrence.
  const existing = automatic
    ? await db
        .prepare(`SELECT id FROM budget_transactions
        WHERE schedule = ? AND date = ? AND tombstone = 0 AND pending = 0 LIMIT 1`)
        .bind(id, date)
        .first<{ id: string }>()
    : null;
  const transactionId = crypto.randomUUID();
  const postedId = existing?.id ?? transactionId;
  const now = Date.now();
  const [, advanced] = await db.batch([
    db
      .prepare(`WITH eligible AS (
        SELECT a.id AS account, dest.id AS destination, reverse.id AS reverse_payee
        FROM budget_accounts a
        LEFT JOIN budget_payees p ON p.id = ?3 AND p.tombstone = 0
        LEFT JOIN budget_accounts dest ON dest.id = p.transfer_acct AND dest.closed = 0 AND dest.tombstone = 0
        LEFT JOIN budget_payees reverse ON reverse.id = (SELECT id FROM budget_payees
          WHERE transfer_acct = a.id AND tombstone = 0 ORDER BY id LIMIT 1)
        WHERE a.id = ?2 AND a.closed = 0 AND a.tombstone = 0
          AND (?3 IS NULL OR p.id IS NOT NULL)
          AND (p.transfer_acct IS NULL OR (dest.id != a.id AND reverse.id IS NOT NULL AND ?4 != 0 AND json_array_length(?9) = 0))
          AND NOT EXISTS (SELECT 1 FROM json_each(?9) child
            WHERE json_extract(child.value, '$.category') IS NOT NULL AND NOT EXISTS (
              SELECT 1 FROM budget_categories c WHERE c.id = json_extract(child.value, '$.category') AND c.tombstone = 0))
          AND NOT EXISTS (SELECT 1 FROM budget_transactions WHERE schedule = ?6 AND date IN (?5, ?8) AND tombstone = 0)
          AND EXISTS (SELECT 1 FROM budget_revisions WHERE id = 'hosted-budget' AND revision = ?7)
      ) INSERT INTO budget_transactions (id, account_id, payee_id, amount, date, schedule, cleared,
        transferred_id, is_parent, is_child, parent_id, category_id, notes, sort_order)
      SELECT ?1, account, ?3, ?4, ?5, ?6, 0, CASE WHEN destination IS NOT NULL THEN ?10 END,
        json_array_length(?9) > 0, 0, NULL, NULL, NULL, NULL FROM eligible
      UNION ALL
      SELECT ?10, destination, reverse_payee, -?4, ?5, NULL, 0, ?1, 0, 0, NULL, NULL, NULL, NULL
        FROM eligible WHERE destination IS NOT NULL
      UNION ALL
      SELECT json_extract(child.value, '$.id'), account, ?3, json_extract(child.value, '$.amount'), ?5,
        NULL, 0, NULL, 0, 1, ?1, json_extract(child.value, '$.category'), json_extract(child.value, '$.notes'), -1 - child.key
        FROM eligible, json_each(?9) child`)
      .bind(
        transactionId,
        account,
        payee,
        amount,
        postingDate,
        id,
        row.revision,
        date,
        JSON.stringify(splits),
        crypto.randomUUID(),
      ),
    nextDate == null
      ? db
          .prepare(`UPDATE budget_records SET row_json = json_set(row_json, '$.completed', 1)
        WHERE table_name = 'schedules' AND record_key = ?1
          AND EXISTS (SELECT 1 FROM budget_transactions WHERE id = ?2 AND date = ?3 AND schedule = ?1 AND tombstone = 0)
          AND EXISTS (SELECT 1 FROM budget_revisions WHERE id = 'hosted-budget' AND revision = ?4)`)
          .bind(id, postedId, postingDate, row.revision)
      : db
          .prepare(`UPDATE budget_records SET row_json = json_set(row_json,
          '$.base_next_date', ?1, '$.local_next_date', ?1, '$.base_next_date_ts', ?2, '$.local_next_date_ts', ?2)
        WHERE table_name = 'schedules_next_date' AND json_extract(row_json, '$.schedule_id') = ?3
          AND coalesce(json_extract(row_json, '$.tombstone'), 0) = 0
          AND EXISTS (SELECT 1 FROM budget_transactions WHERE id = ?4 AND date = ?5 AND schedule = ?3 AND tombstone = 0)
          AND EXISTS (SELECT 1 FROM budget_revisions WHERE id = 'hosted-budget' AND revision = ?6)`)
          .bind(nextDate, now, id, postedId, postingDate, row.revision),
    db.prepare(
      "UPDATE budget_revisions SET revision = revision + 1 WHERE id = 'hosted-budget' AND changes() > 0",
    ),
  ]);
  return advanced.meta.changes > 0;
}

export async function catchUpSchedules(db: D1Database, today = new Date()) {
  // Bound D1 subrequests per invocation and give each selected schedule one
  // attempt before returning to schedules with more than one missed date.
  // Rotate through pages so an unsupported schedule can't permanently block others.
  const limit = 8;
  const { results } = await db
    .prepare(`
    WITH candidates AS (
    SELECT s.record_key AS id,
      CASE WHEN json_extract(n.row_json, '$.local_next_date_ts') = json_extract(n.row_json, '$.base_next_date_ts')
        THEN json_extract(n.row_json, '$.local_next_date') ELSE json_extract(n.row_json, '$.base_next_date') END AS next_date
    FROM budget_records s JOIN budget_records n ON n.table_name = 'schedules_next_date'
      AND json_extract(n.row_json, '$.schedule_id') = s.record_key
    WHERE s.table_name = 'schedules' AND json_extract(s.row_json, '$.posts_transaction') = 1
      AND coalesce(json_extract(s.row_json, '$.completed'), 0) = 0
      AND coalesce(json_extract(s.row_json, '$.tombstone'), 0) = 0
      AND coalesce(json_extract(n.row_json, '$.tombstone'), 0) = 0
      AND next_date <= ?1
    ), ranked AS (
      SELECT id, row_number() OVER (ORDER BY next_date, id) - 1 AS position,
        count(*) OVER () AS total
      FROM candidates
    )
    SELECT id FROM ranked
    ORDER BY (position + total - (?2 * (?3 % ((total + ?2 - 1) / ?2))) % total) % total
    LIMIT ?2
  `)
    .bind(
      ledgerDay(today),
      limit,
      Math.floor(today.getTime() / (15 * 60 * 1000)),
    )
    .all<{ id: string }>();
  if (!results.length) return;

  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const pending = yield* Effect.acquireRelease(
          Queue.bounded<string>(limit),
          Queue.shutdown,
        );
        yield* Queue.offerAll(
          pending,
          results.map(({ id }) => id),
        );

        const postNext = Effect.gen(function* () {
          const item = yield* Queue.poll(pending);
          if (Option.isNone(item)) return false;
          const id = item.value;
          if (
            id &&
            (yield* Effect.promise(() =>
              postOneTimeSchedule(db, id, today, true),
            ))
          ) {
            yield* Queue.offer(pending, id);
          }
          return !(yield* Queue.isEmpty(pending));
        });
        // A successfully posted occurrence can leave the same schedule due
        // again. Rotate it to the tail, but never retry a failed D1 write.
        yield* Effect.repeat(
          postNext,
          Schedule.recurs(limit - 1).pipe(
            Schedule.whileInput((hasMore: boolean) => hasMore),
          ),
        );
      }),
    ),
  );
}
