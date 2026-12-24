import { registerBatch } from '#server/budget/ledger-undo';

type SplitLine = {
  id: string;
  amount: number;
  category: string | null;
  notes: string;
};

export async function readLedgerSplit(
  db: D1Database,
  id: string,
  account: string | null,
) {
  const [parent, children] = await db.batch([
    db
      .prepare(`SELECT t.amount, t.category_id AS category, t.is_parent AS isSplit, r.revision
      FROM budget_transactions t
      JOIN budget_accounts a ON a.id = t.account_id AND a.tombstone = 0 AND a.closed = 0
      JOIN budget_revisions r ON r.id = 'hosted-budget'
      LEFT JOIN budget_payees p ON p.id = t.payee_id
      WHERE t.id = ?1 AND (?2 IS NULL OR t.account_id = ?2) AND t.is_child = 0 AND t.date IS NOT NULL
        AND t.reconciled = 0 AND t.pending = 0 AND t.tombstone = 0 AND t.starting_balance_flag = 0
        AND t.transferred_id IS NULL AND p.transfer_acct IS NULL`)
      .bind(id, account),
    db
      .prepare(`SELECT t.id, t.amount, t.category_id AS category, COALESCE(t.notes, '') AS notes,
      (t.is_parent = 0 AND t.pending = 0 AND t.reconciled = 0 AND t.starting_balance_flag = 0
        AND t.transferred_id IS NULL AND p.transfer_acct IS NULL AND t.account_id = parent.account_id) AS eligible
      FROM budget_transactions t JOIN budget_transactions parent ON parent.id = t.parent_id
      LEFT JOIN budget_payees p ON p.id = t.payee_id
      WHERE t.parent_id = ? AND t.is_child = 1 AND t.tombstone = 0 ORDER BY t.sort_order, t.id`)
      .bind(id),
  ]);
  const [transaction] = parent.results as {
    amount: number;
    revision: number;
    category: string | null;
    isSplit: number;
  }[];
  const lines = children.results as (SplitLine & { eligible: number })[];
  if (
    !transaction ||
    Boolean(transaction.isSplit) !== lines.length > 0 ||
    lines.length > 50 ||
    lines.some(line => !line.eligible)
  ) {
    return null;
  }
  return { ...transaction, lines };
}

export async function updateLedgerSplit(
  db: D1Database,
  id: string,
  account: string | null,
  revision: number,
  lines: SplitLine[],
) {
  if (
    !Number.isSafeInteger(revision) ||
    revision < 0 ||
    lines.length < 2 ||
    lines.length > 50 ||
    new Set(lines.filter(line => line.id).map(line => line.id)).size !==
      lines.filter(line => line.id).length ||
    lines.some(
      line =>
        !Number.isSafeInteger(line.amount) ||
        Math.abs(line.amount) > 999999999999 ||
        line.notes.length > 500,
    )
  ) {
    return false;
  }
  const current = await readLedgerSplit(db, id, account);
  if (
    !current ||
    current.revision !== revision ||
    lines.reduce((sum, line) => sum + line.amount, 0) !== current.amount ||
    lines.some(
      line => line.id && !current.lines.some(child => child.id === line.id),
    )
  ) {
    return false;
  }
  const payload = JSON.stringify(
    lines.map(line => ({ ...line, id: line.id || crypto.randomUUID() })),
  );
  const [, , result] = await registerBatch(db, 'split change', [
    // Validate every category before marking the parent. All later statements
    // are gated by this write or by a successful statement in the same batch.
    db
      .prepare(`UPDATE budget_transactions SET is_parent = 1, category_id = NULL
      WHERE id = ?1 AND EXISTS (SELECT 1 FROM budget_revisions WHERE id = 'hosted-budget' AND revision = ?2)
        AND NOT EXISTS (
          SELECT 1 FROM json_each(?3) j
          WHERE json_extract(j.value, '$.category') IS NOT NULL
            AND NOT EXISTS (SELECT 1 FROM budget_transactions child WHERE child.id = json_extract(j.value, '$.id')
              AND child.parent_id = ?1 AND child.category_id = json_extract(j.value, '$.category'))
            AND NOT EXISTS (SELECT 1 FROM budget_categories c JOIN budget_category_groups g ON g.id = c.category_group_id
              WHERE c.id = json_extract(j.value, '$.category') AND c.tombstone = 0 AND c.hidden = 0 AND g.tombstone = 0 AND g.hidden = 0)
        )`)
      .bind(id, revision, payload),
    db
      .prepare(`INSERT INTO budget_transactions (id, account_id, date, payee_id, amount, category_id, notes, is_child, parent_id, cleared, sort_order)
      SELECT json_extract(j.value, '$.id'), p.account_id, p.date, p.payee_id,
        json_extract(j.value, '$.amount'), json_extract(j.value, '$.category'), json_extract(j.value, '$.notes'),
        1, p.id, p.cleared, CAST(j.key AS INTEGER)
      FROM json_each(?2) j JOIN budget_transactions p ON p.id = ?1 WHERE changes() = 1
      ON CONFLICT (id) DO UPDATE SET amount = excluded.amount, category_id = excluded.category_id,
        notes = excluded.notes, sort_order = excluded.sort_order`)
      .bind(id, payload),
    db.prepare(
      "UPDATE budget_revisions SET revision = revision + 1 WHERE id = 'hosted-budget' AND changes() >= 2",
    ),
    db
      .prepare(`UPDATE budget_transactions SET tombstone = 1
      WHERE parent_id = ?1 AND is_child = 1 AND tombstone = 0 AND changes() = 1
        AND id NOT IN (SELECT json_extract(value, '$.id') FROM json_each(?2))`)
      .bind(id, payload),
  ]);
  return result.meta.changes === 1;
}
