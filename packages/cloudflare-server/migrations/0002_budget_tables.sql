-- The first deployment keeps the canonical budget relational in D1. R2 will
-- later store exported immutable snapshots, not the live mutation path.
CREATE TABLE budget_accounts (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  account_id TEXT,
  balance_current INTEGER,
  balance_available INTEGER,
  balance_limit INTEGER,
  mask TEXT,
  official_name TEXT,
  type TEXT,
  subtype TEXT,
  bank TEXT,
  offbudget INTEGER NOT NULL DEFAULT 0 CHECK (offbudget IN (0, 1)),
  closed INTEGER NOT NULL DEFAULT 0 CHECK (closed IN (0, 1)),
  tombstone INTEGER NOT NULL DEFAULT 0 CHECK (tombstone IN (0, 1))
);

CREATE TABLE budget_category_groups (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  is_income INTEGER NOT NULL DEFAULT 0 CHECK (is_income IN (0, 1)),
  sort_order REAL,
  tombstone INTEGER NOT NULL DEFAULT 0 CHECK (tombstone IN (0, 1))
);

CREATE TABLE budget_categories (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  is_income INTEGER NOT NULL DEFAULT 0 CHECK (is_income IN (0, 1)),
  category_group_id TEXT REFERENCES budget_category_groups(id),
  sort_order REAL,
  tombstone INTEGER NOT NULL DEFAULT 0 CHECK (tombstone IN (0, 1))
);

CREATE TABLE budget_transactions (
  id TEXT PRIMARY KEY,
  account_id TEXT REFERENCES budget_accounts(id),
  category_id TEXT REFERENCES budget_categories(id),
  amount INTEGER NOT NULL,
  description TEXT,
  notes TEXT,
  date INTEGER,
  financial_id TEXT,
  type TEXT,
  location TEXT,
  error TEXT,
  imported_description TEXT,
  starting_balance_flag INTEGER NOT NULL DEFAULT 0 CHECK (starting_balance_flag IN (0, 1)),
  transferred_id TEXT,
  sort_order REAL,
  is_parent INTEGER NOT NULL DEFAULT 0 CHECK (is_parent IN (0, 1)),
  is_child INTEGER NOT NULL DEFAULT 0 CHECK (is_child IN (0, 1)),
  tombstone INTEGER NOT NULL DEFAULT 0 CHECK (tombstone IN (0, 1))
);

CREATE INDEX budget_transactions_date ON budget_transactions(date);
CREATE INDEX budget_transactions_account ON budget_transactions(account_id);
CREATE INDEX budget_transactions_category ON budget_transactions(category_id);
