-- Payees are separate entities referenced by transactions. Keep the
-- transaction reference nullable for starting balances and deleted payees.
CREATE TABLE budget_payees (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  transfer_acct TEXT REFERENCES budget_accounts(id),
  favorite INTEGER NOT NULL DEFAULT 0 CHECK (favorite IN (0, 1)),
  learn_categories INTEGER NOT NULL DEFAULT 0 CHECK (learn_categories IN (0, 1)),
  tombstone INTEGER NOT NULL DEFAULT 0 CHECK (tombstone IN (0, 1))
);

CREATE TABLE budget_import_payees AS
SELECT '' AS import_id, * FROM budget_payees WHERE 0;

ALTER TABLE budget_transactions ADD COLUMN payee_id TEXT REFERENCES budget_payees(id);
ALTER TABLE budget_import_transactions ADD COLUMN payee_id TEXT;

CREATE INDEX budget_payees_name ON budget_payees(name);
CREATE INDEX budget_import_payees_id ON budget_import_payees(import_id, id);
CREATE INDEX budget_transactions_payee ON budget_transactions(payee_id);
