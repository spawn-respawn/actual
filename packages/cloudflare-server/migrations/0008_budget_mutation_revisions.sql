-- A monotonically increasing revision lets clients detect stale mutation
-- batches while D1 remains the single serialized writer for the MVP.
CREATE TABLE budget_revisions (
  id TEXT PRIMARY KEY,
  revision INTEGER NOT NULL DEFAULT 0 CHECK (revision >= 0)
);

INSERT INTO budget_revisions (id, revision) VALUES ('hosted-budget', 0);
