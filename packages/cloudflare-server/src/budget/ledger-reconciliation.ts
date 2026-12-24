import { registerBatch } from '#server/budget/ledger-undo';

export async function readReconciliation(
  db: D1Database,
  account: string,
  date: number,
) {
  return db
    .prepare(`SELECT COALESCE(SUM(t.amount), 0) AS balance,
      COUNT(CASE WHEN t.reconciled = 0 THEN 1 END) AS count,
      (SELECT revision FROM budget_revisions WHERE id = 'hosted-budget') AS revision
    FROM budget_accounts a LEFT JOIN budget_transactions t ON t.account_id = a.id
      AND t.tombstone = 0 AND t.pending = 0 AND t.is_child = 0
      AND (t.cleared = 1 OR t.reconciled = 1) AND t.date <= ?2
    WHERE a.id = ?1 AND a.closed = 0 AND a.tombstone = 0 GROUP BY a.id`)
    .bind(account, date)
    .first<{ balance: number; count: number; revision: number }>();
}

export async function reconcileLedgerAccount(
  db: D1Database,
  account: string,
  date: number,
  balance: number,
  revision: number,
) {
  if (!Number.isSafeInteger(balance) || !Number.isInteger(date)) return false;
  const [, , result] = await registerBatch(db, 'reconciliation', [
    // Check the cleared balance at commit time. An unmatched statement must
    // not lock any rows or change the account's reconciliation state.
    db
      .prepare(`UPDATE budget_accounts SET last_reconciled = ?4
      WHERE id = ?1 AND closed = 0 AND tombstone = 0
      AND EXISTS (SELECT 1 FROM budget_revisions WHERE id = 'hosted-budget' AND revision = ?5) AND (
        SELECT COALESCE(SUM(amount), 0) FROM budget_transactions
        WHERE account_id = ?1 AND tombstone = 0 AND pending = 0 AND is_child = 0
          AND (cleared = 1 OR reconciled = 1) AND date <= ?2
      ) = ?3 AND EXISTS (
        SELECT 1 FROM budget_transactions WHERE account_id = ?1 AND tombstone = 0 AND pending = 0
          AND is_child = 0 AND cleared = 1 AND reconciled = 0 AND date <= ?2
      )`)
      .bind(account, date, balance, String(Date.now()), revision),
    db
      .prepare(`WITH roots AS MATERIALIZED (
      SELECT id FROM budget_transactions WHERE account_id = ?1 AND tombstone = 0 AND pending = 0
        AND is_child = 0 AND cleared = 1 AND reconciled = 0 AND date <= ?2 AND changes() = 1
    ) UPDATE budget_transactions SET reconciled = 1, cleared = 1
      WHERE account_id = ?1 AND tombstone = 0 AND pending = 0
        AND (id IN (SELECT id FROM roots) OR (is_child = 1 AND parent_id IN (SELECT id FROM roots)))`)
      .bind(account, date),
    db.prepare(
      "UPDATE budget_revisions SET revision = revision + 1 WHERE id = 'hosted-budget' AND changes() > 0",
    ),
  ]);
  return result.meta.changes === 1;
}
