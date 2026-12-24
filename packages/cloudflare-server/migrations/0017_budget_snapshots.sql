-- Track immutable R2 snapshots so retention and orphan cleanup can safely
-- remove old objects without losing the active restore pointer.
CREATE TABLE budget_snapshots (
  id TEXT PRIMARY KEY,
  file_id TEXT NOT NULL DEFAULT 'hosted-budget',
  key TEXT NOT NULL UNIQUE,
  checksum TEXT NOT NULL,
  revision INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX budget_snapshots_file_created
  ON budget_snapshots(file_id, created_at DESC);
