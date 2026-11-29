// Enable row capture only for native register writes, in the same atomic batch.
export async function registerBatch(
  db: D1Database,
  label: string,
  statements: D1PreparedStatement[],
) {
  const results = await db.batch([
    db
      .prepare(`INSERT INTO register_undo_context (id, revision, label)
      SELECT 1, revision + 1, ? FROM budget_revisions WHERE id = 'hosted-budget'`)
      .bind(label),
    ...statements,
    db.prepare('DELETE FROM register_undo_context'),
    db.prepare(`DELETE FROM register_undo_rows WHERE revision !=
      (SELECT revision FROM budget_revisions WHERE id = 'hosted-budget')`),
  ]);
  return results.slice(1, statements.length + 1);
}

export async function readLedgerUndo(db: D1Database) {
  return db
    .prepare(`SELECT u.revision, u.label FROM register_undo_rows u
    JOIN budget_revisions r ON r.id = 'hosted-budget' AND r.revision = u.revision LIMIT 1`)
    .first<{ revision: number; label: string }>();
}

export async function undoLedgerChange(db: D1Database, revision: number) {
  if (!Number.isSafeInteger(revision) || revision < 1) return false;
  const results = await db.batch([
    db
      .prepare(`UPDATE budget_transactions SET
        account_id = CASE WHEN u.previous IS NULL THEN account_id ELSE json_extract(u.previous, '$.account') END,
        category_id = CASE WHEN u.previous IS NULL THEN category_id ELSE json_extract(u.previous, '$.category') END,
        payee_id = CASE WHEN u.previous IS NULL THEN payee_id ELSE json_extract(u.previous, '$.payee') END,
        date = CASE WHEN u.previous IS NULL THEN date ELSE json_extract(u.previous, '$.date') END,
        amount = COALESCE(json_extract(u.previous, '$.amount'), amount),
        notes = CASE WHEN u.previous IS NULL THEN notes ELSE json_extract(u.previous, '$.notes') END,
        cleared = COALESCE(json_extract(u.previous, '$.cleared'), cleared),
        reconciled = COALESCE(json_extract(u.previous, '$.reconciled'), reconciled),
        is_parent = COALESCE(json_extract(u.previous, '$.parent'), is_parent),
        sort_order = CASE WHEN u.previous IS NULL THEN sort_order ELSE json_extract(u.previous, '$.sort') END,
        tombstone = COALESCE(json_extract(u.previous, '$.tombstone'), 1)
      FROM register_undo_rows u JOIN budget_revisions r ON r.id = 'hosted-budget' AND r.revision = u.revision
      WHERE u.revision = ? AND u.entity = 'transaction' AND budget_transactions.id = u.row_id`)
      .bind(revision),
    db
      .prepare(`UPDATE budget_accounts SET
        last_reconciled = json_extract(u.previous, '$.last_reconciled'),
        tombstone = COALESCE(json_extract(u.previous, '$.tombstone'), 1)
      FROM register_undo_rows u JOIN budget_revisions r ON r.id = 'hosted-budget' AND r.revision = u.revision
      WHERE u.revision = ? AND u.entity = 'account' AND budget_accounts.id = u.row_id`)
      .bind(revision),
    db
      .prepare(`UPDATE budget_revisions SET revision = revision + 1 WHERE id = 'hosted-budget' AND revision = ?1
      AND EXISTS (SELECT 1 FROM register_undo_rows WHERE revision = ?1)`)
      .bind(revision),
  ]);
  return results[2].meta.changes === 1;
}
