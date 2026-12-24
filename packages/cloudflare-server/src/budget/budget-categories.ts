import { reassignBudgetCategories } from '#server/budget/category-reassignment';
import { BudgetMutationError } from '#server/hosted-errors';

type Entity = 'category' | 'group';
type CategoryChange =
  | {
      operation: 'create';
      entity: Entity;
      name: string;
      groupId: string | null;
      hidden?: boolean;
    }
  | {
      operation: 'update';
      entity: Entity;
      id: string;
      name: string;
      hidden?: boolean;
    }
  | { operation: 'rename'; entity: Entity; id: string; name: string }
  | {
      operation: 'hide' | 'show' | 'up' | 'down';
      entity: Entity;
      id: string;
    }
  | { operation: 'delete'; entity: Entity; id: string; transferId?: string }
  | { operation: 'move'; entity: 'category'; id: string; groupId: string };

function isId(value: unknown): value is string {
  return (
    typeof value === 'string' && value.trim().length > 0 && value.length <= 256
  );
}

export function parseCategoryChange(value: unknown): CategoryChange | null {
  if (!value || typeof value !== 'object') return null;
  const {
    operation,
    entity,
    name: rawName,
    id,
    groupId,
    transferId,
    hidden,
  } = value as Record<string, unknown>;
  if (entity !== 'category' && entity !== 'group') return null;
  const name = typeof rawName === 'string' ? rawName.trim() : '';
  if (operation === 'create' && name && name.length <= 100) {
    if (entity === 'group') return { operation, entity, name, groupId: null };
    return isId(groupId) &&
      (hidden === undefined || typeof hidden === 'boolean')
      ? { operation, entity, name, groupId, hidden }
      : null;
  }
  if (!isId(id)) return null;
  if (
    operation === 'update' &&
    name &&
    name.length <= 100 &&
    (hidden === undefined || typeof hidden === 'boolean')
  ) {
    return { operation, entity, id, name, hidden };
  }
  if (operation === 'rename' && name && name.length <= 100) {
    return { operation, entity, id, name };
  }
  if (operation === 'move' && entity === 'category' && isId(groupId)) {
    return { operation, entity, id, groupId };
  }
  if (
    operation === 'hide' ||
    operation === 'show' ||
    operation === 'up' ||
    operation === 'down'
  ) {
    return { operation, entity, id };
  }
  if (operation === 'delete') {
    if (transferId === undefined) return { operation, entity, id };
    if (isId(transferId) && (entity === 'group' || id !== transferId)) {
      return { operation, entity, id, transferId };
    }
  }
  return null;
}

export async function readBudgetCategories(db: D1Database) {
  const [groups, categories] = await db.batch([
    db.prepare(
      'SELECT id, name, is_income AS income, hidden, sort_order FROM budget_category_groups WHERE tombstone = 0 ORDER BY is_income, sort_order, id',
    ),
    db.prepare(`SELECT c.id, c.name, c.is_income AS income, c.hidden, c.category_group_id AS groupId,
      c.sort_order, c.cleanup_def, c.goal_def, c.template_settings
      FROM budget_categories c JOIN budget_category_groups g ON g.id = c.category_group_id
      WHERE c.tombstone = 0 AND g.tombstone = 0 ORDER BY c.sort_order, c.id`),
  ]);
  type Row = {
    id: string;
    name: string;
    income: number;
    hidden: number;
    sort_order: number | null;
  };
  const rows = categories.results as (Row & {
    groupId: string;
    cleanup_def: string | null;
    goal_def: string | null;
    template_settings: string | null;
  })[];
  return (groups.results as Row[]).map(group => ({
    ...group,
    categories: rows.filter(category => category.groupId === group.id),
  }));
}

export type CategorySortDirection = 'asc' | 'desc';

export async function isCategoryTransferRequired(
  db: D1Database,
  id: string,
): Promise<boolean> {
  const row = await db
    .prepare(
      `SELECT
         EXISTS (
           SELECT 1 FROM budget_transactions t
           WHERE t.tombstone = 0 AND (
             t.category_id = ?1 OR t.category_id IN (
               SELECT record_key FROM budget_records
               WHERE table_name = 'category_mapping'
                 AND json_extract(row_json, '$.transferId') = ?1
             )
           )
         ) AS hasTransactions,
         EXISTS (
           SELECT 1 FROM budget_records r
           WHERE r.table_name IN ('zero_budgets', 'reflect_budgets')
             AND json_extract(r.row_json, '$.category') = ?1
             AND COALESCE(json_extract(r.row_json, '$.amount'), 0) != 0
         ) AS hasAllocations`,
    )
    .bind(id)
    .first<{ hasTransactions: number; hasAllocations: number }>();
  return Boolean(row?.hasTransactions || row?.hasAllocations);
}

export async function sortBudgetCategories(
  db: D1Database,
  groupId: string,
  direction: CategorySortDirection,
): Promise<boolean> {
  const { results } = await db
    .prepare(
      `SELECT id, name FROM budget_categories
       WHERE category_group_id = ? AND tombstone = 0
       ORDER BY sort_order, id`,
    )
    .bind(groupId)
    .all<{ id: string; name: string }>();
  if (results.length === 0) {
    // Match the legacy action: sorting a missing or empty group is a no-op.
    return true;
  }
  const sorted = [...results].sort((a, b) =>
    direction === 'asc'
      ? a.name.localeCompare(b.name)
      : b.name.localeCompare(a.name),
  );
  await db.batch([
    ...sorted.map((category, index) =>
      db
        .prepare(
          `UPDATE budget_categories SET sort_order = ?1
           WHERE id = ?2 AND category_group_id = ?3 AND tombstone = 0`,
        )
        .bind(index, category.id, groupId),
    ),
    db.prepare(
      "UPDATE budget_revisions SET revision = revision + 1 WHERE id = 'hosted-budget' AND changes() > 0",
    ),
  ]);
  return true;
}

export async function changeBudgetCategory(
  db: D1Database,
  change: CategoryChange,
) {
  if (change.operation === 'delete' && change.transferId) {
    return reassignBudgetCategories(
      db,
      change.entity,
      change.id,
      change.transferId,
    );
  }
  const id = change.operation === 'create' ? crypto.randomUUID() : change.id;
  const result = await db.batch([
    categoryStatement(db, change, id),
    db.prepare(
      "UPDATE budget_revisions SET revision = revision + 1 WHERE id = 'hosted-budget' AND changes() > 0",
    ),
  ]);
  return result[0].meta.changes > 0 ? id : null;
}

function categoryStatement(db: D1Database, change: CategoryChange, id: string) {
  const group = change.entity === 'group';
  switch (change.operation) {
    case 'create':
      return group
        ? db
            .prepare(`INSERT INTO budget_category_groups (id, name, sort_order)
            VALUES (?, ?, (SELECT COALESCE(MAX(sort_order), 0) + 1 FROM budget_category_groups WHERE tombstone = 0 AND is_income = 0))`)
            .bind(id, change.name)
        : db
            .prepare(`INSERT INTO budget_categories (id, name, category_group_id, is_income, hidden, sort_order)
            SELECT ?1, ?2, g.id, g.is_income, ?4, (SELECT COALESCE(MAX(sort_order), 0) + 1 FROM budget_categories WHERE category_group_id = g.id AND tombstone = 0)
            FROM budget_category_groups g WHERE g.id = ?3 AND g.tombstone = 0`)
            .bind(
              id,
              change.name,
              change.groupId,
              Number(change.hidden ?? false),
            );
    case 'update':
      return (
        group
          ? db.prepare(
              'UPDATE budget_category_groups SET name = ?1, hidden = CASE WHEN is_income = 0 THEN COALESCE(?2, hidden) ELSE hidden END WHERE id = ?3 AND tombstone = 0',
            )
          : db.prepare(
              'UPDATE budget_categories SET name = ?1, hidden = COALESCE(?2, hidden) WHERE id = ?3 AND tombstone = 0',
            )
      ).bind(
        change.name,
        change.hidden === undefined ? null : Number(change.hidden),
        id,
      );
    case 'rename':
      return (
        group
          ? db.prepare(
              'UPDATE budget_category_groups SET name = ? WHERE id = ? AND tombstone = 0',
            )
          : db.prepare(
              'UPDATE budget_categories SET name = ? WHERE id = ? AND tombstone = 0',
            )
      ).bind(change.name, id);
    case 'hide':
    case 'show':
      return (
        group
          ? db.prepare(
              'UPDATE budget_category_groups SET hidden = ? WHERE id = ? AND tombstone = 0 AND is_income = 0 AND hidden != ?',
            )
          : db.prepare(
              'UPDATE budget_categories SET hidden = ? WHERE id = ? AND tombstone = 0 AND hidden != ?',
            )
      ).bind(
        Number(change.operation === 'hide'),
        id,
        Number(change.operation === 'hide'),
      );
    case 'move':
      return db
        .prepare(`UPDATE budget_categories AS c SET category_group_id = ?2,
        sort_order = (SELECT COALESCE(MAX(sort_order), 0) + 1 FROM budget_categories WHERE category_group_id = ?2 AND tombstone = 0)
        WHERE c.id = ?1 AND c.tombstone = 0 AND c.category_group_id IS NOT ?2
          AND EXISTS (SELECT 1 FROM budget_category_groups g WHERE g.id = ?2 AND g.tombstone = 0 AND g.is_income = c.is_income)`)
        .bind(id, change.groupId);
    case 'delete':
      // Without a destination, only delete categories with no references.
      return group
        ? db
            .prepare(`UPDATE budget_category_groups AS g SET tombstone = 1
            WHERE g.id = ? AND g.tombstone = 0 AND g.is_income = 0
              AND NOT EXISTS (SELECT 1 FROM budget_categories WHERE category_group_id = g.id AND tombstone = 0)`)
            .bind(id)
        : db
            .prepare(`UPDATE budget_categories AS c SET tombstone = 1
            WHERE c.id = ?1 AND c.tombstone = 0
              AND NOT EXISTS (SELECT 1 FROM budget_transactions WHERE category_id = c.id AND tombstone = 0)
              AND NOT EXISTS (SELECT 1 FROM budget_payees WHERE category = c.id AND tombstone = 0)
              AND NOT EXISTS (SELECT 1 FROM budget_records r JOIN json_tree(r.row_json) j
                WHERE j.atom = c.id AND NOT (r.table_name = 'category_mapping' AND r.record_key = c.id))`)
            .bind(id);
    case 'up':
    case 'down':
      return reorderStatement(
        db,
        group,
        id,
        change.operation === 'up' ? -1 : 1,
      );
    default:
      throw new BudgetMutationError({
        kind: 'invalid',
        message: 'Unknown category operation',
      });
  }
}

function reorderStatement(
  db: D1Database,
  group: boolean,
  id: string,
  step: number,
) {
  // Rank siblings before writing so imported NULL, tied or fractional sort
  // orders behave exactly like the grid. A boundary move is a no-op.
  return (
    group
      ? db.prepare(`
    WITH ranked AS MATERIALIZED (
      SELECT g.id, row_number() OVER (ORDER BY g.sort_order, g.id) AS pos
      FROM budget_category_groups g JOIN budget_category_groups source
        ON source.id = ?1 AND source.tombstone = 0 AND source.is_income = g.is_income
      WHERE g.tombstone = 0
    ), target AS MATERIALIZED (
      SELECT a.pos AS old, b.pos AS next FROM ranked a JOIN ranked b ON b.pos = a.pos + ?2 WHERE a.id = ?1
    )
    UPDATE budget_category_groups SET sort_order = CASE ranked.pos WHEN target.old THEN target.next WHEN target.next THEN target.old ELSE ranked.pos END
    FROM ranked CROSS JOIN target WHERE budget_category_groups.id = ranked.id
  `)
      : db.prepare(`
    WITH ranked AS MATERIALIZED (
      SELECT c.id, row_number() OVER (ORDER BY c.sort_order, c.id) AS pos
      FROM budget_categories c JOIN budget_categories source
        ON source.id = ?1 AND source.tombstone = 0 AND source.category_group_id = c.category_group_id
      WHERE c.tombstone = 0
    ), target AS MATERIALIZED (
      SELECT a.pos AS old, b.pos AS next FROM ranked a JOIN ranked b ON b.pos = a.pos + ?2 WHERE a.id = ?1
    )
    UPDATE budget_categories SET sort_order = CASE ranked.pos WHEN target.old THEN target.next WHEN target.next THEN target.old ELSE ranked.pos END
    FROM ranked CROSS JOIN target WHERE budget_categories.id = ranked.id
  `)
  ).bind(id, step);
}
