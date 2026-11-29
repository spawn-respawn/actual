-- Register writers enable capture only inside their atomic D1 batch.
CREATE TABLE register_undo_context (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  revision INTEGER NOT NULL,
  label TEXT NOT NULL
);

CREATE TABLE register_undo_rows (
  revision INTEGER NOT NULL,
  label TEXT NOT NULL,
  entity TEXT NOT NULL,
  row_id TEXT NOT NULL,
  previous TEXT,
  PRIMARY KEY (revision, entity, row_id)
);

CREATE TRIGGER register_undo_transaction_insert AFTER INSERT ON budget_transactions
WHEN EXISTS (SELECT 1 FROM register_undo_context)
BEGIN
  INSERT OR IGNORE INTO register_undo_rows
    SELECT revision, label, 'transaction', NEW.id, NULL FROM register_undo_context;
END;

CREATE TRIGGER register_undo_transaction_update BEFORE UPDATE ON budget_transactions
WHEN EXISTS (SELECT 1 FROM register_undo_context)
BEGIN
  INSERT OR IGNORE INTO register_undo_rows
    SELECT revision, label, 'transaction', OLD.id, json_object(
      'account', OLD.account_id, 'category', OLD.category_id, 'payee', OLD.payee_id,
      'date', OLD.date, 'amount', OLD.amount, 'notes', OLD.notes, 'cleared', OLD.cleared,
      'reconciled', OLD.reconciled, 'parent', OLD.is_parent, 'sort', OLD.sort_order,
      'tombstone', OLD.tombstone
    ) FROM register_undo_context;
END;

CREATE TRIGGER register_undo_account_insert AFTER INSERT ON budget_accounts
WHEN EXISTS (SELECT 1 FROM register_undo_context)
BEGIN
  INSERT OR IGNORE INTO register_undo_rows
    SELECT revision, label, 'account', NEW.id, NULL FROM register_undo_context;
END;

CREATE TRIGGER register_undo_account_update BEFORE UPDATE OF last_reconciled ON budget_accounts
WHEN EXISTS (SELECT 1 FROM register_undo_context)
BEGIN
  INSERT OR IGNORE INTO register_undo_rows
    SELECT revision, label, 'account', OLD.id, json_object('last_reconciled', OLD.last_reconciled, 'tombstone', OLD.tombstone)
    FROM register_undo_context;
END;
