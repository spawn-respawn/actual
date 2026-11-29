import { parseBudgetMonth, readBudgetMonth } from './budget-month';

type BudgetMove = { month: string; from: string; to: string } & (
  | { action?: 'move'; amount: number }
  | { action: 'cover'; amount?: number }
);
const toBudget = 'to-budget';
const maxAmount = 2 ** 51 - 1;

function isCategory(value: unknown): value is string {
  return (
    typeof value === 'string' && Boolean(value.trim()) && value.length <= 256
  );
}

export function parseBudgetMove(value: unknown): BudgetMove | null {
  if (!value || typeof value !== 'object') return null;
  const { month, from, to, amount, action } = value as Record<string, unknown>;
  if (
    typeof month !== 'string' ||
    parseBudgetMonth(month) === null ||
    !isCategory(from) ||
    !isCategory(to) ||
    from === to ||
    (action !== undefined && action !== 'move' && action !== 'cover')
  ) {
    return null;
  }
  if (action === 'cover' && amount === undefined) {
    return { month, from, to, action };
  }
  if (
    typeof amount !== 'number' ||
    !Number.isInteger(amount) ||
    amount <= 0 ||
    amount > maxAmount
  ) {
    return null;
  }
  return action === 'cover'
    ? { month, from, to, amount, action }
    : { month, from, to, amount };
}

export async function moveBudgetMoney(db: D1Database, input: BudgetMove) {
  const month = parseBudgetMonth(input.month);
  if (month === null) throw new RangeError('Invalid budget month');
  const from = input.from === toBudget ? null : input.from;
  const to = input.to === toBudget ? null : input.to;
  if (input.from === input.to) return 0;
  const expectedChanges = from && to ? 2 : 1;
  let amount = input.amount ?? 0;
  let revision: number | null = null;
  if (input.action === 'cover' || from === null) {
    // The revision comes from the same D1 batch as the balances. Do not
    // commit a transfer calculated against a superseded month projection.
    const budget = await readBudgetMonth(db, month);
    const available = budget.summary.toBudget;
    if (available === undefined) return 0;
    const categories = new Map(
      budget.groups
        .filter(group => !group.income)
        .flatMap(group => group.categories.filter(category => !category.income))
        .map(category => [category.id, category.balance]),
    );
    const source = from === null ? available : categories.get(from);
    const destination = to === null ? available : categories.get(to);
    if (source === undefined || destination === undefined) return 0;
    amount =
      input.action === 'cover'
        ? Math.min(input.amount ?? Infinity, source, -destination)
        : Math.min(amount, source);
    revision = budget.revision;
  }
  if (!Number.isSafeInteger(amount) || amount <= 0 || amount > maxAmount) {
    return 0;
  }
  // Materialize the resulting allocations before either write. If a category,
  // record key, or amount is no longer usable, neither allocation is changed.
  const noteId = `budget-${input.month}`;
  const day = new Intl.DateTimeFormat('en-US', {
    month: 'long',
    day: '2-digit',
    timeZone: 'UTC',
  }).format(new Date());
  const [result] = await db.batch([
    db
      .prepare(`
      WITH candidates AS MATERIALIZED (
        SELECT c.id AS category, COALESCE(r.record_key, CAST(?1 AS INTEGER) || '-' || c.id) AS key,
          r.row_json,
          COALESCE(json_extract(r.row_json, '$.amount'), 0) +
            CASE WHEN c.id = ?2 THEN -?4 ELSE ?4 END AS amount
        FROM budget_categories c
        JOIN budget_category_groups g ON g.id = c.category_group_id
        LEFT JOIN budget_records r ON r.table_name = 'zero_budgets' AND r.record_key = (
          SELECT record_key FROM budget_records
          WHERE table_name = 'zero_budgets'
            AND CAST(json_extract(row_json, '$.month') AS INTEGER) = ?1
            AND json_extract(row_json, '$.category') = c.id
          ORDER BY record_key DESC LIMIT 1
        )
        WHERE c.id IN (?2, ?3) AND c.tombstone = 0 AND g.tombstone = 0
          AND (?7 IS NULL OR EXISTS (
            SELECT 1 FROM budget_revisions WHERE id = 'hosted-budget' AND revision = ?7
          ))
          AND c.is_income = 0 AND g.is_income = 0
          AND (r.record_key IS NOT NULL OR NOT EXISTS (
            SELECT 1 FROM budget_records WHERE table_name = 'zero_budgets' AND record_key = CAST(?1 AS INTEGER) || '-' || c.id
          ))
          AND NOT EXISTS (
            SELECT 1 FROM budget_records WHERE table_name = 'preferences' AND record_key = 'budgetType'
              AND json_extract(row_json, '$.value') = 'tracking'
          )
      ), eligible AS MATERIALIZED (
        SELECT * FROM candidates WHERE amount = CAST(amount AS INTEGER) AND amount BETWEEN -?5 AND ?5
      )
      INSERT INTO budget_records (table_name, record_key, row_json)
      SELECT 'zero_budgets', key,
        json_set(COALESCE(row_json, json_object('id', key, 'month', CAST(?1 AS INTEGER), 'category', category, 'carryover', 0)),
          '$.amount', CAST(amount AS INTEGER))
      FROM eligible WHERE (SELECT COUNT(*) FROM eligible) = ?6
      ON CONFLICT (table_name, record_key) DO UPDATE SET row_json = excluded.row_json
    `)
      .bind(month, from, to, amount, maxAmount, expectedChanges, revision),
    // changes() refers to the allocation statement immediately above. The
    // note and revision are part of the same atomic D1 batch as that write.
    db
      .prepare(`
      INSERT INTO budget_records (table_name, record_key, row_json)
      SELECT 'notes', ?1, json_object('id', ?1, 'note',
        '- Reassigned ' || printf('%d.%02d', CAST(?2 AS INTEGER) / 100, CAST(?2 AS INTEGER) % 100)
        || ' from ' || COALESCE((SELECT name FROM budget_categories WHERE id = ?3), 'To Budget')
        || ' → ' || COALESCE((SELECT name FROM budget_categories WHERE id = ?4), ?5)
        || ' on ' || ?6)
      WHERE changes() = ?7
      ON CONFLICT (table_name, record_key) DO UPDATE SET row_json = json_set(
        budget_records.row_json, '$.note',
        CASE WHEN COALESCE(json_extract(budget_records.row_json, '$.note'), '') = '' THEN ''
          ELSE json_extract(budget_records.row_json, '$.note') || char(10) END
        || json_extract(excluded.row_json, '$.note')
      )
    `)
      .bind(
        noteId,
        amount,
        from,
        to,
        input.action === 'cover' ? 'Overbudgeted' : 'To Budget',
        day,
        expectedChanges,
      ),
    db.prepare(`UPDATE budget_revisions SET revision = revision + 1
      WHERE id = 'hosted-budget' AND changes() = 1`),
  ]);
  return result.meta.changes === expectedChanges ? amount : 0;
}
