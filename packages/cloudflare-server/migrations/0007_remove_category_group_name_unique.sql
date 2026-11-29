-- Actual permits category groups with the same name. Rebuild the table because
-- SQLite cannot drop the UNIQUE constraint created by the original schema.
PRAGMA foreign_keys = OFF;

CREATE TABLE budget_category_groups_new (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  is_income INTEGER NOT NULL DEFAULT 0 CHECK (is_income IN (0, 1)),
  sort_order REAL,
  tombstone INTEGER NOT NULL DEFAULT 0 CHECK (tombstone IN (0, 1)),
  hidden INTEGER NOT NULL DEFAULT 0 CHECK (hidden IN (0, 1))
);

INSERT INTO budget_category_groups_new
  (id, name, is_income, sort_order, tombstone, hidden)
SELECT id, name, is_income, sort_order, tombstone, hidden
FROM budget_category_groups;

DROP TABLE budget_category_groups;
ALTER TABLE budget_category_groups_new RENAME TO budget_category_groups;

PRAGMA foreign_keys = ON;
