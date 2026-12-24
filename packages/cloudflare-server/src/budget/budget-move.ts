import { Option, Schema } from 'effect';

import {
  budgetMoveAmount,
  maxBudgetAmount,
  parseBudgetMonth,
  toBudget,
} from '#server/budget/budget-domain';
import { readBudgetMonth } from '#server/budget/budget-month';
import { BudgetMoveSchema } from '#server/budget/budget-month-schema';
import type { BudgetMove } from '#server/budget/budget-month-schema';

const decodeBudgetMove = Schema.decodeUnknownOption(BudgetMoveSchema);

export function parseBudgetMove(value: unknown): BudgetMove | null {
  const move = Option.getOrNull(decodeBudgetMove(value));
  if (!move || move.action === 'cover') return move;
  // Keep "move" the default without echoing it in the response.
  return {
    month: move.month,
    from: move.from,
    to: move.to,
    amount: move.amount,
  };
}

export async function moveBudgetMoney(db: D1Database, input: BudgetMove) {
  const month = parseBudgetMonth(input.month);
  if (month === null) throw new RangeError('Invalid budget month');
  const from = input.from === toBudget ? null : input.from;
  const to = input.to === toBudget ? null : input.to;
  if (input.from === input.to) return 0;
  const expectedChanges = from && to ? 2 : 1;
  // The revision comes from the same D1 batch as the balances. Do not
  // commit a transfer calculated against a superseded month projection.
  const budget =
    input.action === 'cover' || from === null
      ? await readBudgetMonth(db, month)
      : undefined;
  const amount = budgetMoveAmount(input, budget);
  if (amount === 0) return 0;
  const revision = budget?.revision ?? null;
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
      .bind(
        month,
        from,
        to,
        amount,
        maxBudgetAmount,
        expectedChanges,
        revision,
      ),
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
