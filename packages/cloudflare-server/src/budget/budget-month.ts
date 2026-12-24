import { Context, Effect, Layer } from 'effect';
import type { Cause } from 'effect';

import { budgetActivityTotals, monthEnd } from '#server/budget/budget-activity';
import {
  formatBudgetMonth,
  projectMonth,
  validMonth,
} from '#server/budget/budget-domain';
import type {
  Activity,
  Allocation,
  Category,
  Group,
  Hold,
} from '#server/budget/budget-domain';

export { parseBudgetMonth } from '#server/budget/budget-domain';

type BudgetMonthSnapshot = Omit<Parameters<typeof projectMonth>[0], 'month'> & {
  revision: number;
  notes: ReadonlyMap<string, string | null>;
};

export class BudgetMonthStore extends Context.Tag('actual/BudgetMonthStore')<
  BudgetMonthStore,
  {
    load: (
      months: readonly number[],
    ) => Effect.Effect<BudgetMonthSnapshot, Cause.UnknownException>;
  }
>() {}

export const projectBudgetMonths = (months: readonly number[]) =>
  Effect.gen(function* () {
    if (months.length < 1 || months.length > 3 || !months.every(validMonth)) {
      return yield* Effect.fail(
        new RangeError('Expected one to three valid budget months'),
      );
    }
    const store = yield* BudgetMonthStore;
    const { revision, notes, ...data } = yield* store.load(months);
    return months.map(month => ({
      revision,
      note: notes.get(`budget-${formatBudgetMonth(month)}`) ?? '',
      ...projectMonth({ ...data, month }),
    }));
  });

export async function readBudgetMonth(db: D1Database, month: number) {
  const [result] = await readBudgetMonths(db, [month]);
  return result;
}

export function readBudgetMonths(db: D1Database, months: number[]) {
  const store = Layer.succeed(BudgetMonthStore, {
    load: targets =>
      Effect.tryPromise(() => loadBudgetMonthSnapshot(db, targets)),
  });
  return Effect.runPromise(
    projectBudgetMonths(months).pipe(Effect.provide(store)),
  );
}

async function loadBudgetMonthSnapshot(
  db: D1Database,
  months: readonly number[],
): Promise<BudgetMonthSnapshot> {
  // Keep the rows and their revision in one D1 batch so writes can guard
  // against calculations based on a stale snapshot.
  const month = Math.max(...months);
  const [
    preferences,
    groups,
    categories,
    allocations,
    activity,
    holds,
    revision,
    notes,
  ] = await db.batch([
    db.prepare(`SELECT json_extract(row_json, '$.value') AS mode FROM budget_records
      WHERE table_name = 'preferences' AND record_key = 'budgetType'`),
    db.prepare(`SELECT id, name, is_income AS income, hidden FROM budget_category_groups
      WHERE tombstone = 0 ORDER BY is_income, sort_order, id`),
    db.prepare(`SELECT c.id, c.name, c.category_group_id AS groupId, c.is_income AS income, c.hidden
      FROM budget_categories c JOIN budget_category_groups g ON g.id = c.category_group_id
      WHERE c.tombstone = 0 AND g.tombstone = 0 ORDER BY c.sort_order, c.id`),
    db
      .prepare(`SELECT CAST(json_extract(row_json, '$.month') AS INTEGER) AS month,
        json_extract(row_json, '$.category') AS category,
        COALESCE(json_extract(row_json, '$.amount'), 0) AS amount,
        json_extract(row_json, '$.carryover') AS carryover
      FROM budget_records WHERE table_name = CASE WHEN (
        SELECT json_extract(row_json, '$.value') FROM budget_records
        WHERE table_name = 'preferences' AND record_key = 'budgetType'
      ) = 'tracking'
        THEN 'reflect_budgets' ELSE 'zero_budgets' END
        AND CAST(json_extract(row_json, '$.month') AS INTEGER) <= ?`)
      .bind(month),
    budgetActivityTotals(db, monthEnd(month)),
    db.prepare(`SELECT CAST(REPLACE(json_extract(row_json, '$.id'), '-', '') AS INTEGER) AS month,
        COALESCE(json_extract(row_json, '$.buffered'), 0) AS amount
      FROM budget_records WHERE table_name = 'zero_budget_months'`),
    db.prepare(
      "SELECT revision FROM budget_revisions WHERE id = 'hosted-budget'",
    ),
    db
      .prepare(`SELECT record_key AS id, json_extract(row_json, '$.note') AS note
      FROM budget_records WHERE table_name = 'notes'
        AND record_key IN (SELECT value FROM json_each(?))`)
      .bind(
        JSON.stringify(
          months.map(target => `budget-${formatBudgetMonth(target)}`),
        ),
      ),
  ]);
  const [setting] = preferences.results as Array<{ mode: string | null }>;
  const [version] = revision.results as Array<{ revision: number }>;
  const monthNotes = new Map(
    (notes.results as Array<{ id: string; note: string | null }>).map(
      ({ id, note }) => [id, note],
    ),
  );
  return {
    revision: version?.revision ?? 0,
    notes: monthNotes,
    mode: setting?.mode === 'tracking' ? 'tracking' : 'envelope',
    groups: groups.results as Group[],
    categories: categories.results as Category[],
    allocations: allocations.results as Allocation[],
    activity: activity.results as Activity[],
    holds: holds.results as Hold[],
  };
}
