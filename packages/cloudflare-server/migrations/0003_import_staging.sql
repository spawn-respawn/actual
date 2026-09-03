-- Imports are staged separately so a failed upload cannot leave the live budget
-- partially replaced. The import id allows a later upload to be discarded.
CREATE TABLE budget_import_accounts AS
SELECT '' AS import_id, * FROM budget_accounts WHERE 0;

CREATE TABLE budget_import_category_groups AS
SELECT '' AS import_id, * FROM budget_category_groups WHERE 0;

CREATE TABLE budget_import_categories AS
SELECT '' AS import_id, * FROM budget_categories WHERE 0;

CREATE TABLE budget_import_transactions AS
SELECT '' AS import_id, * FROM budget_transactions WHERE 0;

CREATE INDEX budget_import_accounts_id ON budget_import_accounts(import_id, id);
CREATE INDEX budget_import_category_groups_id
  ON budget_import_category_groups(import_id, id);
CREATE INDEX budget_import_categories_id ON budget_import_categories(import_id, id);
CREATE INDEX budget_import_transactions_id
  ON budget_import_transactions(import_id, id);
