import { parseLedgerDate } from './ledger-transfers';

type ScheduleCondition = { field: string; op: string; value: unknown };

function nextOccurrence(value: unknown, after = new Date()) {
  if (typeof value === 'string') return parseLedgerDate(value);
  if (
    !value ||
    typeof value !== 'object' ||
    !('frequency' in value) ||
    !('start' in value)
  ) {
    return null;
  }
  const recur = value as {
    frequency: string;
    interval?: number;
    start: string;
    endDate?: string;
    endMode?: string;
    endOccurrences?: number;
    skipWeekend?: boolean;
    weekendSolveMode?: string;
  };
  const interval =
    Number.isSafeInteger(recur.interval) && (recur.interval ?? 0) > 0
      ? recur.interval!
      : 1;
  const start = new Date(`${recur.start}T00:00:00Z`);
  if (Number.isNaN(start.getTime())) return null;
  const current = new Date(start);
  for (let attempt = 0; attempt < 10000 && current < after; attempt++) {
    if (recur.frequency === 'daily') {
      current.setUTCDate(current.getUTCDate() + interval);
    } else if (recur.frequency === 'weekly') {
      current.setUTCDate(current.getUTCDate() + 7 * interval);
    } else if (recur.frequency === 'monthly') {
      current.setUTCMonth(current.getUTCMonth() + interval);
    } else if (recur.frequency === 'yearly') {
      current.setUTCFullYear(current.getUTCFullYear() + interval);
    } else {
      return null;
    }
  }
  if (
    recur.endMode === 'on_date' &&
    recur.endDate &&
    current.toISOString().slice(0, 10) > recur.endDate
  ) {
    return null;
  }
  if (
    recur.endMode === 'after_n_occurrences' &&
    current.getTime() !== start.getTime() &&
    recur.endOccurrences === 1
  ) {
    return null;
  }
  if (recur.skipWeekend && [0, 6].includes(current.getUTCDay())) {
    current.setUTCDate(
      current.getUTCDate() +
        (recur.weekendSolveMode === 'before'
          ? current.getUTCDay() === 6
            ? -1
            : -2
          : current.getUTCDay() === 6
            ? 2
            : 1),
    );
  }
  return Number(current.toISOString().slice(0, 10).replaceAll('-', ''));
}

export async function saveSchedule(
  db: D1Database,
  input: Record<string, unknown>,
  id?: string,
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
  const nextDate = nextOccurrence(dateCondition?.value);
  if (!nextDate) return null;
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
  const ruleId = existing
    ? await db
        .prepare(
          "SELECT json_extract(row_json, '$.rule') AS id FROM budget_records WHERE table_name = 'schedules' AND record_key = ?",
        )
        .bind(id)
        .first<{ id: string }>()
        .then(row => row?.id)
    : crypto.randomUUID();
  if (!ruleId) return null;
  const scheduleId = existing ? id! : (id ?? crypto.randomUUID());
  const oldDate = await db
    .prepare(
      "SELECT row_json FROM budget_records WHERE table_name = 'schedules_next_date' AND json_extract(row_json, '$.schedule_id') = ? AND coalesce(json_extract(row_json, '$.tombstone'), 0) = 0",
    )
    .bind(scheduleId)
    .first<{ row_json: string }>();
  let existingSchedule: Record<string, unknown> = {};
  let priorDate: Record<string, unknown> = {};
  try {
    if (existing) existingSchedule = JSON.parse(existing.row_json);
    if (oldDate) priorDate = JSON.parse(oldDate.row_json);
  } catch {
    return null;
  }
  const schedule = {
    ...existingSchedule,
    ...(typeof input.name === 'string'
      ? { name: input.name.trim().slice(0, 100) || null }
      : {}),
    id: scheduleId,
    rule: ruleId,
    completed: false,
    posts_transaction: input.posts_transaction === true,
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
    actions: [{ op: 'link-schedule', value: scheduleId }],
    tombstone: false,
  };
  const now = Date.now();
  const next = {
    ...priorDate,
    id: typeof priorDate.id === 'string' ? priorDate.id : crypto.randomUUID(),
    schedule_id: scheduleId,
    local_next_date: nextDate,
    base_next_date: nextDate,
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
  await db.batch([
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
          'INSERT OR REPLACE INTO budget_records (table_name, record_key, row_json) VALUES (?, ?, ?)',
        )
        .bind(table, key, JSON.stringify(value)),
    ),
    db.prepare(
      "UPDATE budget_revisions SET revision = revision + 1 WHERE id = 'hosted-budget'",
    ),
  ]);
  return scheduleId;
}

export async function postOneTimeSchedule(
  db: D1Database,
  id: string,
  today = new Date(),
) {
  const row = await db
    .prepare(`SELECT s.row_json AS schedule, r.row_json AS rule, v.revision
    FROM budget_records s JOIN budget_records r ON r.table_name = 'rules'
      AND r.record_key = json_extract(s.row_json, '$.rule')
    JOIN budget_revisions v ON v.id = 'hosted-budget'
    WHERE s.table_name = 'schedules' AND s.record_key = ?
      AND coalesce(json_extract(s.row_json, '$.completed'), 0) = 0
      AND coalesce(json_extract(s.row_json, '$.tombstone'), 0) = 0
      AND coalesce(json_extract(r.row_json, '$.tombstone'), 0) = 0`)
    .bind(id)
    .first<{ schedule: string; rule: string; revision: number }>();
  if (!row) return false;
  let conditions: ScheduleCondition[];
  try {
    const rule = JSON.parse(row.rule);
    const actions =
      typeof rule.actions === 'string'
        ? JSON.parse(rule.actions)
        : rule.actions;
    if (
      !Array.isArray(actions) ||
      actions.some(
        action => action?.op !== 'link-schedule' || action?.value !== id,
      )
    ) {
      return false;
    }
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
  const date = nextOccurrence(dateCondition?.value, today);
  const account = conditions.find(
    c => c.field === 'account' || c.field === 'acct',
  )?.value;
  const amount = conditions.find(c => c.field === 'amount')?.value;
  const payee =
    conditions.find(c => c.field === 'payee' || c.field === 'description')
      ?.value || null;
  if (
    !date ||
    typeof account !== 'string' ||
    typeof amount !== 'number' ||
    !Number.isSafeInteger(amount) ||
    (payee !== null && typeof payee !== 'string')
  ) {
    return false;
  }
  const recurring = !!dateCondition && typeof dateCondition.value === 'object';
  const recurConfig = recurring
    ? (dateCondition.value as { endMode?: string; endOccurrences?: number })
    : null;
  if (
    recurConfig?.endMode === 'after_n_occurrences' &&
    Number.isSafeInteger(recurConfig.endOccurrences)
  ) {
    const posted = await db
      .prepare(
        'SELECT count(*) AS count FROM budget_transactions WHERE schedule = ? AND tombstone = 0',
      )
      .bind(id)
      .first<{ count: number }>();
    if ((posted?.count ?? 0) >= (recurConfig.endOccurrences ?? 0)) return false;
  }
  const [insert] = await db.batch([
    db
      .prepare(`INSERT INTO budget_transactions (id, account_id, payee_id, amount, date, schedule, cleared)
      SELECT ?1, a.id, ?3, ?4, ?5, ?6, 0 FROM budget_accounts a
      WHERE a.id = ?2 AND a.closed = 0 AND a.tombstone = 0
        AND (?3 IS NULL OR EXISTS (SELECT 1 FROM budget_payees WHERE id = ?3 AND tombstone = 0 AND transfer_acct IS NULL))
        AND NOT EXISTS (SELECT 1 FROM budget_transactions WHERE schedule = ?6 AND date = ?5 AND tombstone = 0)
        AND EXISTS (SELECT 1 FROM budget_revisions WHERE id = 'hosted-budget' AND revision = ?7)`)
      .bind(
        crypto.randomUUID(),
        account,
        payee,
        amount,
        date,
        id,
        row.revision,
      ),
    db
      .prepare(`UPDATE budget_records SET row_json = CASE WHEN ?1 THEN json_set(row_json, '$.completed', 1)
      ELSE json_set(json_set(row_json, '$.base_next_date', ?2), '$.base_next_date_ts', ?3) END
      WHERE changes() = 1 AND table_name = 'schedules' AND record_key = ?4`)
      .bind(Number(!recurring), date, Date.now(), id),
    db.prepare(
      "UPDATE budget_revisions SET revision = revision + 1 WHERE id = 'hosted-budget' AND changes() = 1",
    ),
  ]);
  if (insert.meta.changes !== 1) return false;
  if (recurring) {
    const nextDate = nextOccurrence(
      dateCondition?.value,
      new Date(
        Date.UTC(
          Math.floor(date / 10000),
          (Math.floor(date / 100) % 100) - 1,
          (date % 100) + 1,
        ),
      ),
    );
    if (nextDate) {
      const now = Date.now();
      await db
        .prepare(`UPDATE budget_records SET row_json = json_set(json_set(json_set(json_set(row_json,
        '$.base_next_date', ?1), '$.local_next_date', ?1), '$.base_next_date_ts', ?2), '$.local_next_date_ts', ?2)
        WHERE table_name = 'schedules_next_date' AND json_extract(row_json, '$.schedule_id') = ?3`)
        .bind(nextDate, now, id)
        .run();
    }
  }
  return true;
}
