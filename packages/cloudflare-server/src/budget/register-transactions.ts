import type { TransactionChanges } from '#server/budget/budget-repository';
import { parseLedgerDate } from '#server/budget/ledger-transfers';
import { registerBatch } from '#server/budget/ledger-undo';
import { BudgetMutationError, RevisionConflict } from '#server/hosted-errors';

type Row = {
  id: string;
  accountId: string | null;
  payeeId: string | null;
  categoryId: string | null;
  date: number | null;
  amount: number;
  notes: string | null;
  sortOrder: number | null;
  cleared: number;
  reconciled: number;
  tombstone: number;
  isParent: number;
  isChild: number;
  parentId: string | null;
  transferredId: string | null;
  pending: number;
  startingBalanceFlag: number;
  importedDescription: string | null;
  financialId: string | null;
  error: string | null;
};

function fail(message: string): never {
  throw new BudgetMutationError({
    kind: 'invalid',
    message: `Transaction ${message}`,
  });
}

function validId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 256;
}

export async function changeRegisterTransactions(
  db: D1Database,
  changes: TransactionChanges,
  label = 'register edit',
) {
  const added = changes.added ?? [];
  const updated = changes.updated ?? [];
  const deleted = changes.deleted ?? [];
  const edits = [...added, ...updated, ...deleted];
  if (!edits.length) return 0;
  if (
    edits.some(row => !validId(row?.id)) ||
    new Set(edits.map(row => row.id)).size !== edits.length
  ) {
    fail('change contains an invalid or repeated ID');
  }
  const ids = [
    ...edits.map(row => row.id),
    ...[...added, ...updated].flatMap(row =>
      row.parentId ? [row.parentId] : [],
    ),
  ];
  const [version, transactionRows, accountRows, payeeRows, categoryRows] =
    await db.batch([
      db.prepare(
        "SELECT revision FROM budget_revisions WHERE id = 'hosted-budget'",
      ),
      db
        .prepare(`WITH roots AS (
        SELECT coalesce(parent_id, id) AS id FROM budget_transactions WHERE id IN (SELECT value FROM json_each(?1))
      ) SELECT id, account_id AS accountId, payee_id AS payeeId, category_id AS categoryId,
        date, amount, notes, sort_order AS sortOrder, cleared, reconciled, tombstone, pending,
        is_parent AS isParent, is_child AS isChild, parent_id AS parentId, transferred_id AS transferredId,
        starting_balance_flag AS startingBalanceFlag, imported_description AS importedDescription,
        financial_id AS financialId, error
      FROM budget_transactions WHERE id IN (SELECT value FROM json_each(?1)) OR id IN (SELECT id FROM roots)
        OR (tombstone = 0 AND (parent_id IN (SELECT id FROM roots) OR transferred_id IN (SELECT id FROM roots))) LIMIT 1001`)
        .bind(JSON.stringify(ids)),
      db.prepare(
        'SELECT id, offbudget FROM budget_accounts WHERE closed = 0 AND tombstone = 0',
      ),
      db.prepare(
        'SELECT id, transfer_acct FROM budget_payees WHERE tombstone = 0 ORDER BY id',
      ),
      db.prepare('SELECT id FROM budget_categories WHERE tombstone = 0'),
    ]);
  const revision = (version.results[0] as { revision: number } | undefined)
    ?.revision;
  if (
    revision === undefined ||
    (changes.revision !== undefined && changes.revision !== revision)
  ) {
    throw new RevisionConflict({
      message: 'Revision changed; reload the register',
    });
  }
  if (transactionRows.results.length > 1000) {
    fail('change affects too many linked rows');
  }
  const original = new Map(
    (transactionRows.results as Row[]).map(row => [row.id, row]),
  );
  const rows = new Map(original);
  const localTransferEdits = new Set(
    updated
      .filter(patch =>
        Object.keys(patch).every(key =>
          ['id', 'notes', 'cleared', 'reconciled'].includes(key),
        ),
      )
      .map(patch => patch.id),
  );
  const affected = new Set<string>();
  function put(row: Row) {
    rows.set(row.id, row);
    affected.add(row.id);
  }
  const accounts = new Map(
    (accountRows.results as { id: string; offbudget: number }[]).map(row => [
      row.id,
      row.offbudget,
    ]),
  );
  const payees = new Map(
    (payeeRows.results as { id: string; transfer_acct: string | null }[]).map(
      row => [row.id, row.transfer_acct],
    ),
  );
  const categories = new Set(
    (categoryRows.results as { id: string }[]).map(row => row.id),
  );
  for (const patch of [...added, ...updated]) {
    const old = original.get(patch.id);
    const isNew = added.some(row => row.id === patch.id);
    if (isNew ? old : !old || old.tombstone || old.pending) {
      fail('is not editable');
    }
    const row: Row = old
      ? { ...old }
      : {
          id: patch.id,
          accountId: null,
          payeeId: null,
          categoryId: null,
          date: null,
          amount: 0,
          notes: null,
          sortOrder: null,
          cleared: 0,
          reconciled: 0,
          tombstone: 0,
          isParent: 0,
          isChild: 0,
          parentId: null,
          transferredId: null,
          pending: 0,
          startingBalanceFlag: 0,
          importedDescription: null,
          financialId: null,
          error: null,
        };
    for (const key of [
      'accountId',
      'payeeId',
      'categoryId',
      'date',
      'amount',
      'notes',
      'sortOrder',
      'parentId',
      'importedDescription',
      'financialId',
    ] as const) {
      if (key in patch && patch[key] !== undefined) {
        Object.assign(row, { [key]: patch[key] });
      }
    }
    for (const key of [
      'cleared',
      'reconciled',
      'isParent',
      'isChild',
    ] as const) {
      if (key in patch && patch[key] !== undefined) {
        if (typeof patch[key] !== 'boolean' && patch[key] !== null) {
          fail('flags are invalid');
        }
        row[key] = Number(Boolean(patch[key]));
      }
    }
    // A reconciled entry can be unlocked without changing its financial fields.
    if (
      old?.reconciled &&
      Object.keys(patch).some(
        key => !['id', 'reconciled', 'cleared'].includes(key),
      )
    ) {
      fail('must be unlocked first');
    }
    if (
      old?.startingBalanceFlag &&
      (row.isParent || row.isChild || (row.payeeId && payees.get(row.payeeId)))
    ) {
      fail('opening balance cannot be linked');
    }
    put(row);
  }

  for (const { id } of deleted) {
    const row = rows.get(id);
    if (row?.tombstone && affected.has(id)) continue;
    if (
      !row ||
      row.tombstone ||
      row.reconciled ||
      row.pending ||
      !row.accountId ||
      !accounts.has(row.accountId)
    ) {
      fail('cannot be deleted');
    }
    for (const related of rows.values()) {
      if (
        related.id === id ||
        related.parentId === id ||
        (related.id === row.transferredId && related.transferredId === id)
      ) {
        if (related.reconciled || related.pending) {
          fail('contains a locked linked row');
        }
        put({ ...related, tombstone: 1 });
      }
    }
  }

  for (const id of [...affected]) {
    const row = rows.get(id)!;
    if (row.tombstone || row.isChild) continue;
    const old = original.get(id);
    const paired = old?.transferredId ? rows.get(old.transferredId) : undefined;
    const target = row.payeeId ? payees.get(row.payeeId) : undefined;
    // Older standalone transfers may not have a payee ID. Keep their link
    // when the edit did not explicitly change the payee.
    const transferAccount =
      target ??
      (row.payeeId === old?.payeeId && !row.payeeId ? paired?.accountId : null);
    if (
      old?.transferredId &&
      (!paired ||
        paired.transferredId !== id ||
        paired.tombstone ||
        paired.pending)
    ) {
      fail('has a broken transfer link');
    }
    if (
      paired?.reconciled &&
      (row.amount !== old?.amount ||
        row.date !== old.date ||
        row.accountId !== old.accountId ||
        transferAccount !== paired.accountId)
    ) {
      fail('has a locked transfer counterpart');
    }
    if (!transferAccount) {
      if (paired) {
        if (paired.reconciled) fail('has a locked transfer counterpart');
        put({ ...paired, tombstone: 1 });
        put({ ...row, transferredId: null });
      }
      continue;
    }
    if (paired && affected.has(paired.id)) {
      // Notes and reconciliation flags belong to each register independently.
      // Leave the pair intact rather than rebuilding it from one side's patch.
      if (localTransferEdits.has(id) && localTransferEdits.has(paired.id)) {
        continue;
      }
      fail('cannot edit both sides of a transfer in one batch');
    }
    const reversePayee = [...payees].find(
      ([, account]) => account === row.accountId,
    )?.[0];
    if (
      !row.accountId ||
      !accounts.has(transferAccount) ||
      !reversePayee ||
      transferAccount === row.accountId ||
      row.isParent ||
      row.amount === 0
    ) {
      fail('has an invalid transfer destination');
    }
    const pairId = paired?.id ?? crypto.randomUUID();
    const differentBudget =
      accounts.get(row.accountId) !== accounts.get(transferAccount);
    const category = !differentBudget
      ? null
      : accounts.get(row.accountId) === 0
        ? row.categoryId
        : (paired?.categoryId ?? row.categoryId);
    put({
      ...row,
      transferredId: pairId,
      categoryId: accounts.get(row.accountId) === 0 ? category : null,
    });
    put({
      ...row,
      id: pairId,
      accountId: transferAccount,
      transferredId: id,
      amount: -row.amount,
      payeeId: reversePayee,
      categoryId: accounts.get(transferAccount) === 0 ? category : null,
      cleared: paired?.accountId === transferAccount ? paired.cleared : 0,
      reconciled: paired?.accountId === transferAccount ? paired.reconciled : 0,
      notes: paired ? paired.notes : row.notes,
      financialId: paired?.financialId ?? null,
      importedDescription: paired?.importedDescription ?? null,
    });
  }

  const parents = new Set<string>();
  for (const id of affected) {
    const row = rows.get(id)!;
    if (row.parentId) parents.add(row.parentId);
    const previous = original.get(id);
    if (previous?.parentId) parents.add(previous.parentId);
    if (row.isParent || previous?.isParent) parents.add(id);
  }
  for (const id of parents) {
    const root = rows.get(id);
    const children = [...rows.values()].filter(
      row => !row.tombstone && row.parentId === id,
    );
    if (
      !root ||
      root.isChild ||
      root.transferredId ||
      (root.tombstone && children.length)
    ) {
      fail('has an invalid split parent');
    }
    if (root.tombstone) continue;
    if (!children.length) {
      put({ ...root, isParent: 0, error: null });
      continue;
    }
    if (
      !root.isParent ||
      children.some(
        row =>
          !row.isChild ||
          row.isParent ||
          row.transferredId ||
          (row.payeeId && payees.get(row.payeeId)),
      )
    ) {
      fail('has invalid split lines');
    }
    const difference =
      root.amount - children.reduce((sum, line) => sum + line.amount, 0);
    put({
      ...root,
      categoryId: null,
      error: difference
        ? JSON.stringify({
            type: 'SplitTransactionError',
            version: 1,
            difference,
          })
        : null,
    });
    for (const child of children) {
      if (
        child.accountId !== root.accountId ||
        child.date !== root.date ||
        child.cleared !== root.cleared ||
        child.reconciled !== root.reconciled
      ) {
        put({
          ...child,
          accountId: root.accountId,
          date: root.date,
          cleared: root.cleared,
          reconciled: root.reconciled,
        });
      }
    }
  }

  const payload = [...affected].map(id => rows.get(id)!);
  for (const row of payload) {
    if (row.tombstone) continue;
    const date = String(row.date).replace(
      /^(\d{4})(\d{2})(\d{2})$/,
      '$1-$2-$3',
    );
    if (
      !row.accountId ||
      !accounts.has(row.accountId) ||
      (row.payeeId !== null && !payees.has(row.payeeId)) ||
      (row.categoryId !== null && !categories.has(row.categoryId)) ||
      (row.notes !== null &&
        (typeof row.notes !== 'string' || row.notes.length > 5000)) ||
      (row.financialId !== null && !validId(row.financialId)) ||
      (row.importedDescription !== null &&
        (typeof row.importedDescription !== 'string' ||
          row.importedDescription.length > 1000)) ||
      !Number.isSafeInteger(row.amount) ||
      Math.abs(row.amount) >= 2 ** 51 ||
      (row.sortOrder !== null && !Number.isFinite(row.sortOrder)) ||
      typeof row.date !== 'number' ||
      !parseLedgerDate(date) ||
      Boolean(row.isChild) !== Boolean(row.parentId)
    ) {
      fail('fields are invalid');
    }
  }
  const data = JSON.stringify(payload);
  if (new TextEncoder().encode(data).length > 750000) {
    fail('batch is too large');
  }
  const [, committed] = await registerBatch(db, label, [
    db
      .prepare(`INSERT INTO budget_transactions (id, account_id, payee_id, category_id, date, amount, notes, sort_order,
        cleared, reconciled, tombstone, is_parent, is_child, parent_id, transferred_id, error, imported_description, financial_id)
      SELECT json_extract(value, '$.id'), json_extract(value, '$.accountId'), json_extract(value, '$.payeeId'), json_extract(value, '$.categoryId'),
        json_extract(value, '$.date'), json_extract(value, '$.amount'), json_extract(value, '$.notes'), json_extract(value, '$.sortOrder'),
        json_extract(value, '$.cleared'), json_extract(value, '$.reconciled'), json_extract(value, '$.tombstone'),
        json_extract(value, '$.isParent'), json_extract(value, '$.isChild'), json_extract(value, '$.parentId'), json_extract(value, '$.transferredId'),
        json_extract(value, '$.error'), json_extract(value, '$.importedDescription'), json_extract(value, '$.financialId')
      FROM json_each(?1) WHERE EXISTS (SELECT 1 FROM budget_revisions WHERE id = 'hosted-budget' AND revision = ?2)
      ON CONFLICT(id) DO UPDATE SET account_id = excluded.account_id, payee_id = excluded.payee_id, category_id = excluded.category_id,
        date = excluded.date, amount = excluded.amount, notes = excluded.notes, sort_order = excluded.sort_order,
        cleared = excluded.cleared, reconciled = excluded.reconciled, tombstone = excluded.tombstone, is_parent = excluded.is_parent,
        is_child = excluded.is_child, parent_id = excluded.parent_id, transferred_id = excluded.transferred_id, error = excluded.error,
        imported_description = excluded.imported_description, financial_id = excluded.financial_id`)
      .bind(data, revision),
    db.prepare(
      "UPDATE budget_revisions SET revision = revision + 1 WHERE id = 'hosted-budget' AND changes() > 0",
    ),
  ]);
  if (!committed.meta.changes) {
    throw new RevisionConflict({
      message: 'Revision changed; reload the register',
    });
  }
  return edits.length;
}
