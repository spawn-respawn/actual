import { parseBudgetMonth } from './budget-month';

type AllocationEdit = {
  month: string;
  category: string;
  amount: number;
  mode: 'envelope' | 'tracking';
};

export function parseAllocationEdit(value: unknown): AllocationEdit | null {
  if (typeof value !== 'object' || value === null) return null;
  const { month, category, amount, mode } = value as Record<string, unknown>;
  if (
    typeof month !== 'string' ||
    parseBudgetMonth(month) === null ||
    typeof category !== 'string' ||
    !category.trim() ||
    category.length > 256 ||
    typeof amount !== 'number' ||
    !Number.isInteger(amount) ||
    Math.abs(amount) >= 2 ** 51 ||
    (mode !== 'envelope' && mode !== 'tracking')
  ) {
    return null;
  }
  return { month, category, amount, mode };
}

export async function setBudgetAllocation(
  db: D1Database,
  input: AllocationEdit,
) {
  const month = parseBudgetMonth(input.month);
  if (month === null) throw new RangeError('Invalid budget month');
  const table = input.mode === 'tracking' ? 'reflect_budgets' : 'zero_budgets';
  const [result] = await db.batch([
    db
      .prepare(`
      WITH existing AS (
        SELECT record_key, row_json FROM budget_records
        WHERE table_name = ?1
          AND CAST(json_extract(row_json, '$.month') AS INTEGER) = ?2
          AND json_extract(row_json, '$.category') = ?3
        ORDER BY record_key DESC LIMIT 1
      )
      INSERT INTO budget_records (table_name, record_key, row_json)
      SELECT ?1, COALESCE(existing.record_key, ?6),
        COALESCE(existing.row_json, json_object('id', ?6, 'month', ?2, 'category', ?3, 'carryover', 0, 'amount', ?4))
      FROM budget_categories c
      JOIN budget_category_groups g ON g.id = c.category_group_id
      LEFT JOIN existing ON true
      WHERE c.id = ?3 AND c.tombstone = 0 AND g.tombstone = 0
        AND (?5 = 'tracking' OR (c.is_income = 0 AND g.is_income = 0))
        AND ?5 = CASE WHEN (
          SELECT json_extract(row_json, '$.value') FROM budget_records
          WHERE table_name = 'preferences' AND record_key = 'budgetType'
        ) = 'tracking' THEN 'tracking' ELSE 'envelope' END
      ON CONFLICT (table_name, record_key) DO UPDATE SET
        row_json = json_set(budget_records.row_json, '$.amount', ?4)
      WHERE CAST(json_extract(budget_records.row_json, '$.month') AS INTEGER) = ?2
        AND json_extract(budget_records.row_json, '$.category') = ?3
    `)
      .bind(
        table,
        month,
        input.category,
        input.amount,
        input.mode,
        `${month}-${input.category}`,
      ),
    db.prepare(`
      UPDATE budget_revisions SET revision = revision + 1
      WHERE id = 'hosted-budget' AND changes() > 0
    `),
  ]);
  return result.meta.changes === 1;
}
