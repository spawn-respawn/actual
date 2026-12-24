import { registerBatch } from '#server/budget/ledger-undo';

export async function readLedgerTransfer(
  db: D1Database,
  id: string,
  account: string | null,
) {
  return db
    .prepare(`SELECT t.id, other.id AS pairedId, t.date, t.amount, a.name AS account,
      b.name AS pairedAccount, a.id AS accountId, b.id AS pairedAccountId,
      CASE WHEN a.offbudget = 0 THEN t.category_id ELSE other.category_id END AS category,
      COALESCE(t.notes, '') AS notes, r.revision
    FROM budget_transactions t
    JOIN budget_transactions other ON other.id = t.transferred_id AND other.transferred_id = t.id
    JOIN budget_accounts a ON a.id = t.account_id AND a.tombstone = 0 AND a.closed = 0
    JOIN budget_accounts b ON b.id = other.account_id AND b.tombstone = 0 AND b.closed = 0
    JOIN budget_revisions r ON r.id = 'hosted-budget'
    WHERE t.id = ?1 AND (?2 IS NULL OR t.account_id = ?2)
      AND a.id != b.id AND t.amount != 0 AND t.amount = -other.amount
      AND t.tombstone = 0 AND t.pending = 0 AND t.reconciled = 0
      AND other.tombstone = 0 AND other.pending = 0 AND other.reconciled = 0
      AND t.is_parent = 0 AND t.is_child = 0 AND t.starting_balance_flag = 0
      AND other.is_parent = 0 AND other.is_child = 0 AND other.starting_balance_flag = 0`)
    .bind(id, account)
    .first<{
      id: string;
      pairedId: string;
      date: number | null;
      amount: number;
      account: string;
      pairedAccount: string;
      accountId: string;
      pairedAccountId: string;
      category: string | null;
      notes: string;
      revision: number;
    }>();
}

export function parseLedgerDate(value: FormDataEntryValue | null) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return null;
  }
  const date = new Date(`${value}T00:00:00Z`);
  if (
    Number.isNaN(date.getTime()) ||
    date.toISOString().slice(0, 10) !== value
  ) {
    return null;
  }
  const number = Number(value.replaceAll('-', ''));
  return number >= 19000101 ? number : null;
}

type TransferEdit = {
  date: number;
  amount: number;
  notes: string;
  revision: number;
  accounts?: { selected: string; paired: string; category: string | null };
};

export async function updateLedgerTransfer(
  db: D1Database,
  id: string,
  account: string | null,
  edit: TransferEdit,
) {
  const current = await readLedgerTransfer(db, id, account);
  if (
    !current ||
    current.revision !== edit.revision ||
    edit.notes.length > 500 ||
    !Number.isSafeInteger(edit.amount) ||
    edit.amount <= 0 ||
    edit.amount > 999999999999
  ) {
    return false;
  }
  const amount = current.amount < 0 ? -edit.amount : edit.amount;
  const selected = edit.accounts?.selected ?? current.accountId;
  const paired = edit.accounts?.paired ?? current.pairedAccountId;
  const category = edit.accounts ? edit.accounts.category : current.category;
  const relink =
    selected !== current.accountId || paired !== current.pairedAccountId;
  if (selected === paired) return false;
  const [, result] = await registerBatch(db, 'transfer edit', [
    db
      .prepare(`UPDATE budget_transactions SET date = ?3,
        amount = CASE WHEN budget_transactions.id = ?1 THEN ?4 ELSE -?4 END,
        notes = CASE WHEN budget_transactions.id = ?1 THEN ?5 ELSE notes END,
        account_id = CASE WHEN budget_transactions.id = ?1 THEN ?7 ELSE ?8 END,
        cleared = CASE WHEN budget_transactions.account_id != CASE WHEN budget_transactions.id = ?1 THEN ?7 ELSE ?8 END THEN 0 ELSE cleared END,
        payee_id = CASE WHEN ?10 = 1 THEN NULL ELSE payee_id END,
        category_id = CASE WHEN a.offbudget = b.offbudget THEN NULL
          WHEN (budget_transactions.id = ?1 AND a.offbudget = 0) OR (budget_transactions.id = ?2 AND b.offbudget = 0) THEN ?9 ELSE NULL END
      FROM budget_accounts a, budget_accounts b
      WHERE budget_transactions.id IN (?1, ?2) AND a.id = ?7 AND b.id = ?8
        AND a.tombstone = 0 AND a.closed = 0 AND b.tombstone = 0 AND b.closed = 0
        AND (a.offbudget = b.offbudget OR (?10 = 0 AND ?9 IS ?11) OR EXISTS (
          SELECT 1 FROM budget_categories c JOIN budget_category_groups g ON g.id = c.category_group_id
          WHERE c.id = ?9 AND c.tombstone = 0 AND c.hidden = 0 AND g.tombstone = 0 AND g.hidden = 0
        )) AND EXISTS (SELECT 1 FROM budget_revisions WHERE id = 'hosted-budget' AND revision = ?6)`)
      .bind(
        current.id,
        current.pairedId,
        edit.date,
        amount,
        edit.notes,
        edit.revision,
        selected,
        paired,
        category,
        Number(relink),
        current.category,
      ),
    db.prepare(
      "UPDATE budget_revisions SET revision = revision + 1 WHERE id = 'hosted-budget' AND changes() = 2",
    ),
  ]);
  return result.meta.changes === 1;
}

export async function createLedgerTransfer(
  db: D1Database,
  from: string,
  to: string,
  input: Omit<TransferEdit, 'revision'> & { category: string | null },
) {
  if (
    from === to ||
    !Number.isSafeInteger(input.amount) ||
    input.amount <= 0 ||
    input.notes.length > 500
  ) {
    return false;
  }
  const [, result] = await registerBatch(db, 'transfer creation', [
    db
      .prepare(`WITH pair AS MATERIALIZED (
      SELECT a.offbudget AS source_off, b.offbudget AS destination_off
      FROM budget_accounts a JOIN budget_accounts b ON b.id = ?2
      WHERE a.id = ?1 AND a.closed = 0 AND a.tombstone = 0 AND b.closed = 0 AND b.tombstone = 0
        AND (a.offbudget = b.offbudget OR EXISTS (
          SELECT 1 FROM budget_categories c JOIN budget_category_groups g ON g.id = c.category_group_id
          WHERE c.id = ?7 AND c.hidden = 0 AND c.tombstone = 0 AND g.hidden = 0 AND g.tombstone = 0
        ))
    ) INSERT INTO budget_transactions (id, account_id, date, amount, notes, transferred_id, category_id, cleared)
      SELECT ?3, ?1, ?5, -?6, ?8, ?4, CASE WHEN source_off = 0 AND destination_off = 1 THEN ?7 END, 0 FROM pair
      UNION ALL
      SELECT ?4, ?2, ?5, ?6, ?8, ?3, CASE WHEN source_off = 1 AND destination_off = 0 THEN ?7 END, 0 FROM pair`)
      .bind(
        from,
        to,
        crypto.randomUUID(),
        crypto.randomUUID(),
        input.date,
        input.amount,
        input.category,
        input.notes,
      ),
    db.prepare(
      "UPDATE budget_revisions SET revision = revision + 1 WHERE id = 'hosted-budget' AND changes() = 2",
    ),
  ]);
  return result.meta.changes === 1;
}
