import type { TransactionUpdate } from '#server/budget/budget-repository';
import { registerBatch } from '#server/budget/ledger-undo';
import { changeRegisterTransactions } from '#server/budget/register-transactions';
import { BudgetMutationError } from '#server/hosted-errors';

function invalid(message: string): never {
  throw new BudgetMutationError({ kind: 'invalid', message });
}

const TRANSACTION_SORT_INCREMENT = 1024;
const SORT_INCREMENT = 16384;

type SortRow = { id: string; sort_order: number };

function shoveSortOrdersDescending<T extends SortRow>(
  items: T[],
  targetId: string | null = null,
  movingId: string | null = null,
  sortIncrement: number = SORT_INCREMENT,
): { sort_order: number; updates: Array<{ id: string; sort_order: number }> } {
  const updates: Array<{ id: string; sort_order: number }> = [];
  if (!targetId) {
    return {
      updates,
      sort_order:
        items.length > 0 ? items[0].sort_order + sortIncrement : sortIncrement,
    };
  }
  const targetIdx = items.findIndex(item => item.id === targetId);
  if (targetIdx === -1) {
    return {
      updates,
      sort_order:
        items.length > 0
          ? items[items.length - 1].sort_order - sortIncrement
          : sortIncrement,
    };
  }
  const target = items[targetIdx];
  const nextIdx = items.findIndex(
    (item, idx) => idx > targetIdx && (!movingId || item.id !== movingId),
  );
  const next = nextIdx === -1 ? null : items[nextIdx];
  const gap = target.sort_order - (next ? next.sort_order : 0);
  if (gap > 2) {
    const newSortOrder =
      nextIdx === -1
        ? target.sort_order - sortIncrement
        : next
          ? Math.round((target.sort_order + next.sort_order) / 2)
          : target.sort_order - sortIncrement;
    return { updates, sort_order: newSortOrder };
  }
  let newOrder = target.sort_order - sortIncrement;
  for (let i = targetIdx + 1; i < items.length; i++) {
    if (movingId && items[i].id === movingId) continue;
    if (items[i].sort_order >= newOrder) {
      updates.push({ id: items[i].id, sort_order: newOrder });
      newOrder -= sortIncrement;
    } else {
      break;
    }
  }
  return {
    updates,
    sort_order: Math.round(target.sort_order - sortIncrement / 2),
  };
}

function isoDate(value: number) {
  const text = String(value);
  return `${text.slice(0, 4)}-${text.slice(4, 6)}-${text.slice(6, 8)}`;
}

export async function moveRegisterTransaction(
  db: D1Database,
  input: Record<string, unknown>,
) {
  const id = input.id;
  const accountId = input.accountId;
  const targetId =
    input.targetId === null || typeof input.targetId === 'string'
      ? input.targetId
      : null;
  if (
    typeof id !== 'string' ||
    typeof accountId !== 'string' ||
    !id ||
    !accountId
  ) {
    throw invalid('Invalid transaction move');
  }
  const transaction = await db
    .prepare(
      `SELECT id, account_id, date, is_child, parent_id, coalesce(sort_order, 0) AS sort_order
       FROM budget_transactions WHERE id = ? AND tombstone = 0 AND pending = 0`,
    )
    .bind(id)
    .first<{
      id: string;
      account_id: string;
      date: number;
      is_child: number;
      parent_id: string | null;
      sort_order: number;
    }>();
  if (!transaction) throw invalid(`Transaction not found: ${id}`);
  if (transaction.account_id !== accountId) {
    throw invalid(`Transaction ${id} does not belong to account ${accountId}`);
  }
  const isChild = Boolean(transaction.is_child && transaction.parent_id);
  const { results: candidates } = await db
    .prepare(
      isChild
        ? `SELECT id, coalesce(sort_order, 0) AS sort_order
           FROM budget_transactions
           WHERE parent_id = ? AND tombstone = 0 AND is_child = 1
           ORDER BY coalesce(sort_order, 0) DESC, id`
        : `SELECT id, coalesce(sort_order, 0) AS sort_order
           FROM budget_transactions
           WHERE account_id = ? AND date = ? AND is_child = 0 AND tombstone = 0
           ORDER BY coalesce(sort_order, 0) DESC, id`,
    )
    .bind(
      isChild ? transaction.parent_id : accountId,
      ...(isChild ? [] : [transaction.date]),
    )
    .all<SortRow>();
  const items =
    candidates.length > 0
      ? (candidates as SortRow[])
      : [{ id, sort_order: transaction.sort_order }];
  const ordered = items.some(item => item.id === id)
    ? items
    : [{ id, sort_order: transaction.sort_order }, ...items].sort(
        (a, b) => b.sort_order - a.sort_order || a.id.localeCompare(b.id),
      );
  const { sort_order: newSortOrder, updates } = shoveSortOrdersDescending(
    ordered,
    targetId,
    id,
    TRANSACTION_SORT_INCREMENT,
  );

  const updatesById = new Map<string, number>();
  for (const update of updates) updatesById.set(update.id, update.sort_order);
  updatesById.set(id, newSortOrder);

  if (!isChild) {
    const parents = Array.from(updatesById.entries());
    for (const [parentId, parentSort] of parents) {
      const { results: children } = await db
        .prepare(
          `SELECT id FROM budget_transactions
           WHERE parent_id = ? AND tombstone = 0 AND is_child = 1
           ORDER BY coalesce(sort_order, 0) DESC, id`,
        )
        .bind(parentId)
        .all<{ id: string }>();
      if (children.length === 0) continue;
      const siblingOrders = Array.from(updatesById.values())
        .filter(order => order < parentSort)
        .sort((a, b) => b - a);
      const nextSiblingSort =
        siblingOrders[0] ?? parentSort - TRANSACTION_SORT_INCREMENT;
      const gap = parentSort - nextSiblingSort;
      for (let index = 0; index < children.length; index++) {
        const childSort =
          parentSort - ((index + 1) * gap) / (children.length + 1);
        updatesById.set(children[index].id, childSort);
      }
    }
  }

  const statements = Array.from(updatesById.entries()).map(([rowId, sort]) =>
    db
      .prepare(
        `UPDATE budget_transactions SET sort_order = ?1
         WHERE id = ?2 AND EXISTS (
           SELECT 1 FROM budget_revisions WHERE id = 'hosted-budget'
         )`,
      )
      .bind(sort, rowId),
  );
  statements.push(
    db.prepare(
      "UPDATE budget_revisions SET revision = revision + 1 WHERE id = 'hosted-budget' AND changes() > 0",
    ),
  );
  await registerBatch(db, 'transaction reorder', statements);
  return { ok: true };
}

type DbRow = {
  id: string;
  account_id: string;
  payee_id: string | null;
  category_id: string | null;
  date: number | null;
  amount: number;
  notes: string | null;
  sort_order: number | null;
  cleared: number;
  reconciled: number;
  tombstone: number;
  is_parent: number;
  is_child: number;
  parent_id: string | null;
  transferred_id: string | null;
  pending: number;
  starting_balance_flag: number;
  imported_description: string | null;
  financial_id: string | null;
  schedule: string | null;
};

export async function mergeRegisterTransactions(db: D1Database, ids: unknown) {
  if (
    !Array.isArray(ids) ||
    ids.length !== 2 ||
    ids.some(id => typeof id !== 'string' || !id) ||
    ids[0] === ids[1]
  ) {
    throw invalid('Merging requires exactly two distinct transactions');
  }
  const [firstId, secondId] = ids as [string, string];
  const { results } = await db
    .prepare(
      `SELECT * FROM budget_transactions WHERE id IN (?1, ?2) AND tombstone = 0 AND pending = 0`,
    )
    .bind(firstId, secondId)
    .all<DbRow>();
  const rows = new Map(results.map(row => [row.id, row]));
  const a = rows.get(firstId);
  const b = rows.get(secondId);
  if (!a || !b) {
    throw invalid('One of the provided transactions does not exist');
  }
  if (a.account_id !== b.account_id) {
    throw invalid('Cannot merge transactions from different accounts');
  }
  if (a.amount !== b.amount) {
    throw invalid('Cannot merge transactions with different amounts');
  }
  if (a.transferred_id && b.transferred_id && a.payee_id !== b.payee_id) {
    throw invalid('Cannot merge transfers to different accounts');
  }

  let keep = a;
  let drop = b;
  if (b.financial_id && !a.financial_id) {
    keep = b;
    drop = a;
  } else if (a.financial_id && !b.financial_id) {
    keep = a;
    drop = b;
  } else if (b.imported_description && !a.imported_description) {
    keep = b;
    drop = a;
  } else if (a.imported_description && !b.imported_description) {
    keep = a;
    drop = b;
  } else if ((a.date ?? 0) >= (b.date ?? 0)) {
    keep = b;
    drop = a;
  }

  const { results: children } = await db
    .prepare(
      `SELECT * FROM budget_transactions
       WHERE parent_id IN (?1, ?2) AND is_child = 1 AND tombstone = 0`,
    )
    .bind(keep.id, drop.id)
    .all<DbRow>();
  const keepChildren = children.filter(child => child.parent_id === keep.id);
  const dropChildren = children.filter(child => child.parent_id === drop.id);
  const moveChildren = keepChildren.length === 0 && dropChildren.length > 0;

  const updates: TransactionUpdate[] = [];
  const keepPatch: TransactionUpdate = {
    id: keep.id,
    payeeId: keep.payee_id || drop.payee_id || null,
    categoryId: moveChildren
      ? null
      : keep.category_id || drop.category_id || null,
    notes: keep.notes || drop.notes || null,
    cleared: Boolean(keep.cleared || drop.cleared),
    reconciled: Boolean(keep.reconciled || drop.reconciled),
  };
  if (moveChildren) {
    keepPatch.isParent = true;
    for (const child of dropChildren) {
      updates.push({ id: child.id, parentId: keep.id });
    }
  }
  updates.push(keepPatch);
  const changes = {
    updated: updates,
    deleted: [{ id: drop.id }],
  };
  await changeRegisterTransactions(db, changes, 'transaction merge');
  return keep.id;
}

export async function moveScheduleOrder(
  db: D1Database,
  id: string,
  targetId: string | null,
) {
  const { results } = await db
    .prepare(
      `SELECT record_key AS id, coalesce(json_extract(row_json, '$.sort_order'), 0) AS sort_order
       FROM budget_records
       WHERE table_name = 'schedules' AND coalesce(json_extract(row_json, '$.tombstone'), 0) = 0`,
    )
    .all<SortRow>();
  const items = results as SortRow[];
  if (!items.some(item => item.id === id)) {
    throw invalid('Schedule not found');
  }
  const { sort_order: newSortOrder, updates } = shoveSortOrdersDescending(
    items,
    targetId,
    id,
    SORT_INCREMENT,
  );
  const revision = await db
    .prepare("SELECT revision FROM budget_revisions WHERE id = 'hosted-budget'")
    .first<number>('revision');
  if (revision === null) return false;
  const statements = [
    db
      .prepare(
        `UPDATE budget_records SET row_json = json_set(row_json, '$.sort_order', ?1)
         WHERE table_name = 'schedules' AND record_key = ?2
           AND EXISTS (SELECT 1 FROM budget_revisions WHERE id = 'hosted-budget' AND revision = ?3)`,
      )
      .bind(newSortOrder, id, revision),
    ...updates.map(update =>
      db
        .prepare(
          `UPDATE budget_records SET row_json = json_set(row_json, '$.sort_order', ?1)
           WHERE table_name = 'schedules' AND record_key = ?2
             AND EXISTS (SELECT 1 FROM budget_revisions WHERE id = 'hosted-budget' AND revision = ?3)`,
        )
        .bind(update.sort_order, update.id, revision),
    ),
    db.prepare(
      "UPDATE budget_revisions SET revision = revision + 1 WHERE id = 'hosted-budget' AND changes() > 0",
    ),
  ];
  const result = await db.batch(statements);
  return result.at(-1)?.meta.changes === 1;
}

export async function repairSplitTransactions(db: D1Database) {
  const blankPayees = await db
    .prepare(
      `SELECT t.id, p.payee_id FROM budget_transactions t
       JOIN budget_transactions p ON p.id = t.parent_id AND p.tombstone = 0
       WHERE t.is_child = 1 AND t.tombstone = 0 AND t.payee_id IS NULL AND p.payee_id IS NOT NULL`,
    )
    .all<{ id: string; payee_id: string }>();
  const cleared = await db
    .prepare(
      `SELECT t.id, p.cleared FROM budget_transactions t
       JOIN budget_transactions p ON p.id = t.parent_id AND p.tombstone = 0
       WHERE t.is_child = 1 AND t.tombstone = 0 AND t.cleared != p.cleared`,
    )
    .all<{ id: string; cleared: number }>();
  const deleted = await db
    .prepare(
      `SELECT t.id FROM budget_transactions t
       LEFT JOIN budget_transactions p ON p.id = t.parent_id AND p.tombstone = 0
       WHERE t.is_child = 1 AND t.tombstone = 0 AND p.id IS NULL`,
    )
    .all<{ id: string }>();
  const brokenTransfers = await db
    .prepare(
      `SELECT t1.id FROM budget_transactions t1
       JOIN budget_accounts a1 ON a1.id = t1.account_id
       JOIN budget_transactions t2 ON t2.id = t1.transferred_id AND t2.tombstone = 0
       JOIN budget_accounts a2 ON a2.id = t2.account_id
       WHERE t1.tombstone = 0 AND t1.category_id IS NOT NULL
         AND a1.offbudget = a2.offbudget`,
    )
    .all<{ id: string }>();
  const errorRows = await db
    .prepare(
      `SELECT id FROM budget_transactions
       WHERE error IS NOT NULL AND is_parent = 0 AND tombstone = 0`,
    )
    .all<{ id: string }>();
  const parentCategories = await db
    .prepare(
      `SELECT id FROM budget_transactions
       WHERE is_parent = 1 AND category_id IS NOT NULL AND tombstone = 0`,
    )
    .all<{ id: string }>();
  const mismatches = await db
    .prepare(
      `SELECT p.id, p.date, p.amount, COALESCE(SUM(c.amount), 0) AS child_total
       FROM budget_transactions p
       LEFT JOIN budget_transactions c ON c.parent_id = p.id AND c.is_child = 1 AND c.tombstone = 0
       WHERE p.is_parent = 1 AND p.tombstone = 0
       GROUP BY p.id
       HAVING COALESCE(SUM(c.amount), 0) != p.amount`,
    )
    .all<{ id: string; date: number; amount: number; child_total: number }>();

  const statements: D1PreparedStatement[] = [];
  for (const row of blankPayees.results) {
    statements.push(
      db
        .prepare('UPDATE budget_transactions SET payee_id = ?1 WHERE id = ?2')
        .bind(row.payee_id, row.id),
    );
  }
  for (const row of cleared.results) {
    statements.push(
      db
        .prepare('UPDATE budget_transactions SET cleared = ?1 WHERE id = ?2')
        .bind(row.cleared, row.id),
    );
  }
  for (const row of deleted.results) {
    statements.push(
      db
        .prepare('UPDATE budget_transactions SET tombstone = 1 WHERE id = ?')
        .bind(row.id),
    );
  }
  for (const row of brokenTransfers.results) {
    statements.push(
      db
        .prepare(
          'UPDATE budget_transactions SET category_id = NULL WHERE id = ?',
        )
        .bind(row.id),
    );
  }
  for (const row of errorRows.results) {
    statements.push(
      db
        .prepare('UPDATE budget_transactions SET error = NULL WHERE id = ?')
        .bind(row.id),
    );
  }
  for (const row of parentCategories.results) {
    statements.push(
      db
        .prepare(
          'UPDATE budget_transactions SET category_id = NULL WHERE id = ?',
        )
        .bind(row.id),
    );
  }
  if (statements.length > 0) {
    statements.push(
      db.prepare(
        "UPDATE budget_revisions SET revision = revision + 1 WHERE id = 'hosted-budget' AND changes() > 0",
      ),
    );
    await registerBatch(db, 'split repair', statements);
  }
  return {
    numBlankPayees: blankPayees.results.length,
    numCleared: cleared.results.length,
    numDeleted: deleted.results.length,
    numTransfersFixed: brokenTransfers.results.length,
    numNonParentErrorsFixed: errorRows.results.length,
    numParentTransactionsWithCategoryFixed: parentCategories.results.length,
    mismatchedSplits: mismatches.results.map(row => ({
      id: row.id,
      date: row.date == null ? '' : isoDate(row.date),
      amount: row.amount,
      childTotal: row.child_total,
    })),
  };
}
