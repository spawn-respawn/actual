-- Old entries do not contain all linked-transaction fields.
DELETE FROM register_undo_rows;
ALTER TABLE register_undo_rows ADD COLUMN redo INTEGER NOT NULL DEFAULT 0;
ALTER TABLE register_undo_rows ADD COLUMN next TEXT;
CREATE TABLE register_history_head (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  revision INTEGER NOT NULL
);
INSERT INTO register_history_head SELECT 1, revision FROM budget_revisions WHERE id = 'hosted-budget';

CREATE VIEW register_history_current AS
SELECT 'transaction' AS entity, t.id AS row_id, json_object(
      'account', t.account_id, 'category', t.category_id, 'payee', t.payee_id,
      'date', t.date, 'amount', t.amount, 'notes', t.notes, 'cleared', t.cleared,
      'reconciled', t.reconciled, 'parent', t.is_parent, 'sort', t.sort_order,
      'child', t.is_child, 'parentId', t.parent_id, 'transfer', t.transferred_id,
      'error', t.error, 'financialId', t.financial_id, 'imported', t.imported_description,
      'tombstone', t.tombstone
    ) AS state
FROM budget_transactions t
UNION ALL
SELECT 'account', id, json_object('last_reconciled', last_reconciled, 'tombstone', tombstone)
FROM budget_accounts;

DROP TRIGGER register_undo_transaction_update;
CREATE TRIGGER register_undo_transaction_update BEFORE UPDATE ON budget_transactions
WHEN EXISTS (SELECT 1 FROM register_undo_context)
BEGIN
  INSERT OR IGNORE INTO register_undo_rows (revision, label, entity, row_id, previous)
    SELECT revision, label, 'transaction', OLD.id, json_object(
      'account', OLD.account_id, 'category', OLD.category_id, 'payee', OLD.payee_id,
      'date', OLD.date, 'amount', OLD.amount, 'notes', OLD.notes, 'cleared', OLD.cleared,
      'reconciled', OLD.reconciled, 'parent', OLD.is_parent, 'sort', OLD.sort_order,
      'child', OLD.is_child, 'parentId', OLD.parent_id, 'transfer', OLD.transferred_id,
      'error', OLD.error, 'financialId', OLD.financial_id, 'imported', OLD.imported_description,
      'tombstone', OLD.tombstone
    ) FROM register_undo_context;
END;

DROP TRIGGER register_undo_transaction_insert;
CREATE TRIGGER register_undo_transaction_insert AFTER INSERT ON budget_transactions
WHEN EXISTS (SELECT 1 FROM register_undo_context)
BEGIN
  INSERT OR IGNORE INTO register_undo_rows (revision, label, entity, row_id, previous)
    SELECT revision, label, 'transaction', NEW.id, NULL FROM register_undo_context;
END;

DROP TRIGGER register_undo_account_insert;
CREATE TRIGGER register_undo_account_insert AFTER INSERT ON budget_accounts
WHEN EXISTS (SELECT 1 FROM register_undo_context)
BEGIN
  INSERT OR IGNORE INTO register_undo_rows (revision, label, entity, row_id, previous)
    SELECT revision, label, 'account', NEW.id, NULL FROM register_undo_context;
END;

DROP TRIGGER register_undo_account_update;
CREATE TRIGGER register_undo_account_update BEFORE UPDATE OF last_reconciled, tombstone ON budget_accounts
WHEN EXISTS (SELECT 1 FROM register_undo_context)
BEGIN
  INSERT OR IGNORE INTO register_undo_rows (revision, label, entity, row_id, previous)
    SELECT revision, label, 'account', OLD.id, json_object('last_reconciled', OLD.last_reconciled, 'tombstone', OLD.tombstone)
    FROM register_undo_context;
END;
