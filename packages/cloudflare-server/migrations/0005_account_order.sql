ALTER TABLE budget_accounts ADD COLUMN sort_order REAL;
ALTER TABLE budget_import_accounts ADD COLUMN sort_order REAL;

CREATE INDEX budget_accounts_order ON budget_accounts(sort_order, name, id);
