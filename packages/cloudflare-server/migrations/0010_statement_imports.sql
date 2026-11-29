CREATE TABLE budget_statement_imports (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  revision INTEGER NOT NULL,
  row_count INTEGER NOT NULL,
  undone INTEGER NOT NULL DEFAULT 0 CHECK (undone IN (0, 1))
);

CREATE UNIQUE INDEX budget_statement_imports_active
  ON budget_statement_imports (account_id, fingerprint) WHERE undone = 0;
