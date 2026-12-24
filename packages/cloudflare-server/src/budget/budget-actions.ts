import { budgetActivityTotals, monthEnd } from '#server/budget/budget-activity';
import {
  parseBudgetMonth,
  readBudgetMonths,
} from '#server/budget/budget-month';

type Allocation = {
  month: number;
  category: string;
  amount?: number;
  carryover?: number;
};

function priorMonth(month: number) {
  return month % 100 === 1 ? month - 89 : month - 1;
}

async function readAverageSpending(
  db: D1Database,
  table: string,
  end: number,
  count: number,
) {
  const amounts = new Map<string, number>();
  if (end < 190001) return amounts;

  const months: number[] = [];
  for (
    let month = end;
    months.length < count && month >= 190001;
    month = priorMonth(month)
  ) {
    months.push(month);
  }
  const [activity, history] = await db.batch([
    budgetActivityTotals(db, monthEnd(end)),
    db
      .prepare(`SELECT json_extract(row_json, '$.category') AS category,
      min(CAST(json_extract(row_json, '$.month') AS INTEGER)) AS month
      FROM budget_records WHERE table_name = ? AND CAST(json_extract(row_json, '$.month') AS INTEGER) <= ?
      GROUP BY category`)
      .bind(table, end),
  ]);
  const first = new Map(
    (history.results as Array<{ category: string; month: number }>).map(row => [
      row.category,
      row.month,
    ]),
  );
  const totals = new Map<string, number>();
  const included = new Set(months);
  for (const row of activity.results as Array<{
    category: string;
    month: number;
    amount: number;
  }>) {
    first.set(
      row.category,
      Math.min(first.get(row.category) ?? row.month, row.month),
    );
    if (included.has(row.month)) {
      totals.set(row.category, (totals.get(row.category) ?? 0) + row.amount);
    }
  }
  for (const [category, total] of totals) {
    const earliest = first.get(category) ?? end;
    const divisor = months.filter(month => month >= earliest).length;
    if (divisor > 0) amounts.set(category, Math.round(total / divisor));
  }
  return amounts;
}

export async function applyBudgetAction(
  db: D1Database,
  input: Record<string, unknown>,
  today = new Date(),
) {
  const { action, category, amount, flag, count } = input;
  const month =
    typeof input.month === 'string' ? parseBudgetMonth(input.month) : null;
  if (
    month === null ||
    typeof input.month !== 'string' ||
    (category !== undefined &&
      (typeof category !== 'string' || !category || category.length > 256))
  ) {
    return 'invalid';
  }
  if (
    action === 'hold' &&
    (typeof amount !== 'number' ||
      !Number.isSafeInteger(amount) ||
      Math.abs(amount) >= 2 ** 51)
  ) {
    return 'invalid';
  }
  if (
    action === 'carryover' &&
    (typeof category !== 'string' || typeof flag !== 'boolean')
  ) {
    return 'invalid';
  }
  if (action === 'copy-year' && typeof category !== 'string') return 'invalid';
  if (
    action !== 'hold' &&
    action !== 'reset-hold' &&
    action !== 'carryover' &&
    action !== 'reset-income' &&
    action !== 'copy' &&
    action !== 'copy-year' &&
    action !== 'zero' &&
    action !== 'average'
  ) {
    return 'invalid';
  }
  if (action === 'average' && count !== 3 && count !== 6 && count !== 12) {
    return 'invalid';
  }

  const previous = priorMonth(month);
  const previousValid = previous >= 190001;
  const [current, prior] = await readBudgetMonths(
    db,
    action === 'copy' && previousValid ? [month, previous] : [month],
  );
  const table =
    current.mode === 'tracking' ? 'reflect_budgets' : 'zero_budgets';
  let mutation: D1PreparedStatement;
  if (action === 'hold' || action === 'reset-hold') {
    if (current.summary.toBudget === undefined) return 'conflict';
    if (action === 'hold' && current.summary.toBudget <= 0) return 'ok';
    const buffered = current.summary.buffered ?? 0;
    const next =
      action === 'reset-hold'
        ? 0
        : buffered +
          Math.min(
            Math.max(Number(amount), -buffered),
            current.summary.toBudget,
          );
    if (!Number.isSafeInteger(next) || next >= 2 ** 51) return 'conflict';
    mutation = db
      .prepare(`INSERT INTO budget_records (table_name, record_key, row_json)
      SELECT 'zero_budget_months', ?1, json_object('id', ?1, 'buffered', ?2)
      WHERE EXISTS (SELECT 1 FROM budget_revisions WHERE id = 'hosted-budget' AND revision = ?3)
      ON CONFLICT (table_name, record_key) DO UPDATE SET row_json = json_set(budget_records.row_json, '$.buffered', ?2)`)
      .bind(input.month, next, current.revision);
  } else {
    const categories = current.groups.flatMap(group =>
      group.categories.map(row => ({ ...row, groupHidden: group.hidden })),
    );
    const targets = categories.filter(
      row => category === undefined || row.id === category,
    );
    if (category !== undefined && targets.length !== 1) return 'conflict';
    const previousAmounts = new Map(
      prior?.groups.flatMap(group =>
        group.categories.map(row => [row.id, row.budgeted] as const),
      ),
    );
    // The bulk copy command only overwrites categories with a prior allocation record.
    const priorIds =
      action === 'copy' && category === undefined
        ? new Set(
            (
              await db
                .prepare(`SELECT json_extract(row_json, '$.category') AS id FROM budget_records
          WHERE table_name = ? AND CAST(json_extract(row_json, '$.month') AS INTEGER) = ?`)
                .bind(table, previous)
                .all<{ id: string }>()
            ).results.map(row => row.id),
          )
        : null;
    const thisMonth = today.getUTCFullYear() * 100 + today.getUTCMonth() + 1;
    const averages =
      action === 'average' && typeof count === 'number'
        ? await readAverageSpending(
            db,
            table,
            priorMonth(Math.min(month, thisMonth)),
            count,
          )
        : null;
    const rows: Allocation[] = [];
    for (const row of targets) {
      const base = { month, category: row.id };
      if (action === 'carryover') {
        rows.push({ ...base, carryover: Number(flag) });
      } else if (action === 'reset-income') {
        if (row.income) rows.push({ ...base, carryover: 0 });
      } else if (row.income && current.mode === 'envelope') {
        if (category !== undefined) return 'conflict';
      } else if (action === 'zero') {
        rows.push({ ...base, amount: 0 });
      } else if (
        averages &&
        (category !== undefined || (!row.hidden && !row.groupHidden))
      ) {
        const average = averages.get(row.id) ?? 0;
        rows.push({ ...base, amount: row.income ? average : -average });
      } else if (
        action === 'copy' &&
        (!priorIds || (priorIds.has(row.id) && !row.hidden && !row.groupHidden))
      ) {
        rows.push({ ...base, amount: previousAmounts.get(row.id) ?? 0 });
      } else if (action === 'copy-year') {
        const december = Math.floor(month / 100) * 100 + 12;
        for (let future = month + 1; future <= december; future++) {
          rows.push({ ...base, month: future, amount: row.budgeted });
        }
      }
    }
    if (!rows.length) return 'ok';
    mutation = db
      .prepare(`WITH desired AS (
        SELECT json_extract(value, '$.month') AS month, json_extract(value, '$.category') AS category,
          json_extract(value, '$.amount') AS amount, json_extract(value, '$.carryover') AS carryover
        FROM json_each(?1)
      ), existing AS MATERIALIZED (
        SELECT d.*, COALESCE((SELECT record_key FROM budget_records
          WHERE table_name = ?2 AND CAST(json_extract(row_json, '$.month') AS INTEGER) = d.month
            AND json_extract(row_json, '$.category') = d.category ORDER BY record_key DESC LIMIT 1),
          d.month || '-' || d.category) AS key
        FROM desired d WHERE EXISTS (SELECT 1 FROM budget_revisions WHERE id = 'hosted-budget' AND revision = ?3)
      )
      INSERT INTO budget_records (table_name, record_key, row_json)
      SELECT ?2, key, json_object('id', key, 'month', month, 'category', category, 'amount', amount, 'carryover', carryover)
      FROM existing WHERE true
      ON CONFLICT (table_name, record_key) DO UPDATE SET row_json = json_set(budget_records.row_json,
        '$.amount', coalesce(json_extract(excluded.row_json, '$.amount'), json_extract(budget_records.row_json, '$.amount')),
        '$.carryover', coalesce(json_extract(excluded.row_json, '$.carryover'), json_extract(budget_records.row_json, '$.carryover')))
      WHERE CAST(json_extract(budget_records.row_json, '$.month') AS INTEGER) = json_extract(excluded.row_json, '$.month')
        AND json_extract(budget_records.row_json, '$.category') = json_extract(excluded.row_json, '$.category')`)
      .bind(JSON.stringify(rows), table, current.revision);
  }
  const [changed] = await db.batch([
    mutation,
    db.prepare(
      "UPDATE budget_revisions SET revision = revision + 1 WHERE id = 'hosted-budget' AND changes() > 0",
    ),
  ]);
  return changed.meta.changes ? 'ok' : 'conflict';
}
