// Capture row changes in the same D1 batch as a register write.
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
    db.prepare(`UPDATE register_undo_rows AS u SET next = (
        SELECT state FROM register_history_current c WHERE c.entity = u.entity AND c.row_id = u.row_id)
      WHERE u.revision = (SELECT revision FROM register_undo_context)
        AND u.revision = (SELECT revision FROM budget_revisions WHERE id = 'hosted-budget')`),
    db.prepare(`DELETE FROM register_undo_rows WHERE revision < (SELECT revision FROM register_undo_context)
      AND (redo = 1 OR (SELECT revision FROM register_history_head) != (SELECT revision - 1 FROM register_undo_context))
      AND EXISTS (SELECT 1 FROM register_undo_rows WHERE revision = (SELECT revision FROM register_undo_context))`),
    db.prepare(`UPDATE register_history_head SET revision = (SELECT revision FROM register_undo_context)
      WHERE EXISTS (SELECT 1 FROM register_undo_rows WHERE revision = (SELECT revision FROM register_undo_context))`),
    db.prepare(`DELETE FROM register_undo_rows WHERE revision NOT IN (
      SELECT DISTINCT revision FROM register_undo_rows ORDER BY revision DESC LIMIT 50)`),
    db.prepare('DELETE FROM register_undo_context'),
  ]);
  return results.slice(1, statements.length + 1);
}

export async function readLedgerUndo(db: D1Database, redo = false) {
  return db
    .prepare(`SELECT u.revision, u.label, h.revision AS head FROM register_undo_rows u
    JOIN register_history_head h ON h.id = 1
    JOIN budget_revisions r ON r.id = 'hosted-budget' AND r.revision = h.revision
    WHERE u.redo = ?1
    ORDER BY CASE WHEN ?1 THEN u.revision ELSE -u.revision END LIMIT 1`)
    .bind(Number(redo))
    .first<{ revision: number; label: string; head: number }>();
}

export async function undoLedgerChange(
  db: D1Database,
  revision: number,
  redo = false,
) {
  const entry = await readLedgerUndo(db, redo);
  if (!entry || entry.revision !== revision) return false;
  const { head } = entry;
  const results = await db.batch([
    db
      .prepare(`UPDATE budget_transactions SET
        account_id = CASE WHEN u.state IS NULL THEN account_id ELSE json_extract(u.state, '$.account') END,
        category_id = CASE WHEN u.state IS NULL THEN category_id ELSE json_extract(u.state, '$.category') END,
        payee_id = CASE WHEN u.state IS NULL THEN payee_id ELSE json_extract(u.state, '$.payee') END,
        date = CASE WHEN u.state IS NULL THEN date ELSE json_extract(u.state, '$.date') END,
        amount = COALESCE(json_extract(u.state, '$.amount'), amount),
        notes = CASE WHEN u.state IS NULL THEN notes ELSE json_extract(u.state, '$.notes') END,
        cleared = COALESCE(json_extract(u.state, '$.cleared'), cleared),
        reconciled = COALESCE(json_extract(u.state, '$.reconciled'), reconciled),
        is_parent = COALESCE(json_extract(u.state, '$.parent'), is_parent),
        sort_order = CASE WHEN u.state IS NULL THEN sort_order ELSE json_extract(u.state, '$.sort') END,
        is_child = COALESCE(json_extract(u.state, '$.child'), is_child),
        parent_id = CASE WHEN u.state IS NULL THEN parent_id ELSE json_extract(u.state, '$.parentId') END,
        transferred_id = CASE WHEN u.state IS NULL THEN transferred_id ELSE json_extract(u.state, '$.transfer') END,
        error = CASE WHEN u.state IS NULL THEN error ELSE json_extract(u.state, '$.error') END,
        financial_id = CASE WHEN u.state IS NULL THEN financial_id ELSE json_extract(u.state, '$.financialId') END,
        imported_description = CASE WHEN u.state IS NULL THEN imported_description ELSE json_extract(u.state, '$.imported') END,
        tombstone = COALESCE(json_extract(u.state, '$.tombstone'), 1)
      FROM (SELECT *, CASE WHEN ?2 THEN next ELSE previous END AS state FROM register_undo_rows) u
      WHERE u.revision = ?1 AND u.redo = ?2 AND EXISTS (SELECT 1 FROM budget_revisions r JOIN register_history_head h ON h.revision = r.revision WHERE r.id = 'hosted-budget' AND r.revision = ?3) AND u.entity = 'transaction' AND budget_transactions.id = u.row_id`)
      .bind(revision, Number(redo), head),
    db
      .prepare(`UPDATE budget_accounts SET
        last_reconciled = json_extract(u.state, '$.last_reconciled'),
        tombstone = COALESCE(json_extract(u.state, '$.tombstone'), 1)
      FROM (SELECT *, CASE WHEN ?2 THEN next ELSE previous END AS state FROM register_undo_rows) u
      WHERE u.revision = ?1 AND u.redo = ?2 AND EXISTS (SELECT 1 FROM budget_revisions r JOIN register_history_head h ON h.revision = r.revision WHERE r.id = 'hosted-budget' AND r.revision = ?3) AND u.entity = 'account' AND budget_accounts.id = u.row_id`)
      .bind(revision, Number(redo), head),
    db
      .prepare(`UPDATE register_undo_rows SET redo = 1 - ?2
      WHERE revision = ?1 AND redo = ?2 AND EXISTS (
        SELECT 1 FROM budget_revisions r JOIN register_history_head h ON r.revision = h.revision
        WHERE r.id = 'hosted-budget' AND r.revision = ?3)`)
      .bind(revision, Number(redo), head),
    db.prepare(
      `UPDATE budget_revisions SET revision = revision + 1 WHERE id = 'hosted-budget' AND changes() > 0`,
    ),
    db
      .prepare(
        `UPDATE register_history_head SET revision = ?1 + 1 WHERE revision = ?1 AND changes() = 1`,
      )
      .bind(head),
  ]);
  return results.at(-1)?.meta.changes === 1;
}
