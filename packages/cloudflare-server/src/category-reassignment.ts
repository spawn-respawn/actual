// Read the allocation records and revision together, then guard every write
// with that revision. The D1 batch commits the reassignment as one change.
export async function reassignBudgetCategories(
  db: D1Database,
  entity: 'category' | 'group',
  id: string,
  target: string,
) {
  if (entity === 'category' && id === target) return null;
  const [state, members, allocations] = await db.batch([
    db
      .prepare(`SELECT revision FROM budget_revisions WHERE id = 'hosted-budget'
      AND EXISTS (
        SELECT 1 FROM budget_categories source
        JOIN budget_categories destination ON destination.id = ?2 AND destination.is_income = source.is_income
        JOIN budget_category_groups sg ON sg.id = source.category_group_id AND sg.tombstone = 0
        JOIN budget_category_groups dg ON dg.id = destination.category_group_id AND dg.tombstone = 0
        WHERE source.id = ?1 AND source.tombstone = 0 AND destination.tombstone = 0
      ) AND ?3 = 'category'
      UNION ALL
      SELECT revision FROM budget_revisions WHERE id = 'hosted-budget' AND ?3 = 'group'
        AND EXISTS (SELECT 1 FROM budget_category_groups WHERE id = ?1 AND tombstone = 0 AND is_income = 0)
        AND EXISTS (SELECT 1 FROM budget_categories c JOIN budget_category_groups g ON g.id = c.category_group_id
          WHERE c.id = ?2 AND c.tombstone = 0 AND c.is_income = 0
            AND g.tombstone = 0 AND g.is_income = 0 AND g.id != ?1)
        AND NOT EXISTS (SELECT 1 FROM budget_categories WHERE category_group_id = ?1 AND tombstone = 0 AND is_income != 0)`)
      .bind(id, target, entity),
    db
      .prepare(`SELECT id FROM budget_categories WHERE tombstone = 0
      AND ((?2 = 'category' AND id = ?1) OR (?2 = 'group' AND category_group_id = ?1))`)
      .bind(id, entity),
    db
      .prepare(`SELECT table_name, record_key, row_json FROM budget_records
      WHERE table_name IN ('zero_budgets', 'reflect_budgets')
        AND json_extract(row_json, '$.category') IN (
          SELECT ?2 UNION ALL SELECT id FROM budget_categories WHERE tombstone = 0
            AND ((?3 = 'category' AND id = ?1) OR (?3 = 'group' AND category_group_id = ?1))
        )`)
      .bind(id, target, entity),
  ]);
  const version = state.results[0] as { revision: number } | undefined;
  if (!version) return null;
  const updates = combineAllocations(
    allocations.results as Allocation[],
    target,
  );
  if (!updates) return null;
  const sourceIds = JSON.stringify(
    (members.results as { id: string }[]).map(row => row.id),
  );
  const revision = version.revision;
  const results = await db.batch([
    db
      .prepare(`INSERT INTO budget_records (table_name, record_key, row_json)
      SELECT json_extract(value, '$.table'), json_extract(value, '$.key'), json_extract(value, '$.row')
      FROM json_each(?1)
      WHERE EXISTS (SELECT 1 FROM budget_revisions WHERE id = 'hosted-budget' AND revision = ?2)
      ON CONFLICT (table_name, record_key) DO UPDATE SET row_json = excluded.row_json`)
      .bind(JSON.stringify(updates), revision),
    // Also relabel transactions recorded against an older alias of the source.
    db
      .prepare(`UPDATE budget_transactions SET category_id = ?2
      WHERE (category_id IN (SELECT value FROM json_each(?1)) OR category_id IN (
        SELECT record_key FROM budget_records WHERE table_name = 'category_mapping'
          AND json_extract(row_json, '$.transferId') IN (SELECT value FROM json_each(?1))
      )) AND EXISTS (SELECT 1 FROM budget_revisions WHERE id = 'hosted-budget' AND revision = ?3)`)
      .bind(sourceIds, target, revision),
    db
      .prepare(`UPDATE budget_payees SET category = ?2 WHERE category IN (SELECT value FROM json_each(?1))
      AND EXISTS (SELECT 1 FROM budget_revisions WHERE id = 'hosted-budget' AND revision = ?3)`)
      .bind(sourceIds, target, revision),
    db
      .prepare(`UPDATE budget_records SET row_json = json_set(row_json, '$.transferId', ?2)
      WHERE table_name = 'category_mapping' AND json_extract(row_json, '$.transferId') IN (SELECT value FROM json_each(?1))
        AND EXISTS (SELECT 1 FROM budget_revisions WHERE id = 'hosted-budget' AND revision = ?3)`)
      .bind(sourceIds, target, revision),
    db
      .prepare(`INSERT INTO budget_records (table_name, record_key, row_json)
      SELECT 'category_mapping', value, json_object('id', value, 'transferId', ?2)
      FROM json_each(?1) WHERE EXISTS (SELECT 1 FROM budget_revisions WHERE id = 'hosted-budget' AND revision = ?3)
      ON CONFLICT (table_name, record_key) DO UPDATE SET row_json = json_set(budget_records.row_json, '$.transferId', ?2)`)
      .bind(sourceIds, target, revision),
    db
      .prepare(`UPDATE budget_categories SET tombstone = 1 WHERE id IN (SELECT value FROM json_each(?1))
      AND EXISTS (SELECT 1 FROM budget_revisions WHERE id = 'hosted-budget' AND revision = ?2)`)
      .bind(sourceIds, revision),
    ...(entity === 'group'
      ? [
          db
            .prepare(`UPDATE budget_category_groups SET tombstone = 1 WHERE id = ?1
      AND EXISTS (SELECT 1 FROM budget_revisions WHERE id = 'hosted-budget' AND revision = ?2)`)
            .bind(id, revision),
        ]
      : []),
    db
      .prepare(`UPDATE budget_revisions SET revision = revision + 1
      WHERE id = 'hosted-budget' AND revision = ? AND changes() = 1`)
      .bind(revision),
  ]);
  return results.at(-1)?.meta.changes === 1 ? id : null;
}

type Allocation = { table_name: string; record_key: string; row_json: string };
type Row = Record<string, unknown>;

function combineAllocations(allocations: Allocation[], target: string) {
  const sources = new Map<string, Map<unknown, Row>>();
  const destinations = new Map<string, { key: string; row: Row }>();
  for (const allocation of allocations) {
    let row: Row;
    try {
      row = JSON.parse(allocation.row_json) as Row;
    } catch {
      return null;
    }
    const month = Number(row.month);
    if (
      !Number.isInteger(month) ||
      month < 101 ||
      month > 999912 ||
      month % 100 < 1 ||
      month % 100 > 12
    ) {
      return null;
    }
    const key = `${allocation.table_name}:${month}`;
    if (row.category !== target) {
      const bucket = sources.get(key) ?? new Map<unknown, Row>();
      if (bucket.has(row.category)) return null;
      bucket.set(row.category, row);
      sources.set(key, bucket);
    } else {
      if (destinations.has(key)) return null;
      destinations.set(key, { key: allocation.record_key, row });
    }
  }
  return mergeRows(sources, destinations, target);
}

function mergeRows(
  sources: Map<string, Map<unknown, Row>>,
  destinations: Map<string, { key: string; row: Row }>,
  target: string,
) {
  const updates: { table: string; key: string; row: string }[] = [];
  for (const [bucket, rows] of sources) {
    const destination = destinations.get(bucket);
    const oldAmount = destination?.row.amount ?? 0;
    if (typeof oldAmount !== 'number' || !Number.isSafeInteger(oldAmount)) {
      return null;
    }
    let sum = BigInt(oldAmount);
    let carryover = 0;
    for (const source of rows.values()) {
      const amount = source.amount ?? 0;
      if (typeof amount !== 'number' || !Number.isSafeInteger(amount)) {
        return null;
      }
      sum += BigInt(amount);
      if (source.carryover === 1) carryover = 1;
    }
    const amount = Number(sum);
    if (Math.abs(amount) >= 2 ** 51) return null;
    const [table, month] = bucket.split(':');
    const key = destination?.key ?? crypto.randomUUID();
    const row = {
      ...(destination?.row ?? {
        id: key,
        month: Number(month),
        category: target,
        carryover,
      }),
      amount,
    };
    updates.push({ table, key, row: JSON.stringify(row) });
  }
  return updates;
}
