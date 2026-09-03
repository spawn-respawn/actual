-- Keep the core tables relational while preserving every other persisted budget
-- table losslessly until its Worker-native query and mutation API is ported.
ALTER TABLE budget_accounts ADD COLUMN account_sync_source TEXT;
ALTER TABLE budget_accounts ADD COLUMN last_reconciled TEXT;
ALTER TABLE budget_accounts ADD COLUMN last_sync TEXT;
ALTER TABLE budget_accounts ADD COLUMN bank_sync_status TEXT;
ALTER TABLE budget_accounts ADD COLUMN account_group_id TEXT;

ALTER TABLE budget_category_groups ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0;

ALTER TABLE budget_categories ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0;
ALTER TABLE budget_categories ADD COLUMN goal_def TEXT;
ALTER TABLE budget_categories ADD COLUMN cleanup_def TEXT;
ALTER TABLE budget_categories ADD COLUMN template_settings TEXT;

ALTER TABLE budget_payees ADD COLUMN category TEXT;

ALTER TABLE budget_transactions ADD COLUMN parent_id TEXT;
ALTER TABLE budget_transactions ADD COLUMN cleared INTEGER NOT NULL DEFAULT 1;
ALTER TABLE budget_transactions ADD COLUMN pending INTEGER NOT NULL DEFAULT 0;
ALTER TABLE budget_transactions ADD COLUMN reconciled INTEGER NOT NULL DEFAULT 0;
ALTER TABLE budget_transactions ADD COLUMN schedule TEXT;
ALTER TABLE budget_transactions ADD COLUMN raw_synced_data TEXT;

ALTER TABLE budget_import_accounts ADD COLUMN account_sync_source TEXT;
ALTER TABLE budget_import_accounts ADD COLUMN last_reconciled TEXT;
ALTER TABLE budget_import_accounts ADD COLUMN last_sync TEXT;
ALTER TABLE budget_import_accounts ADD COLUMN bank_sync_status TEXT;
ALTER TABLE budget_import_accounts ADD COLUMN account_group_id TEXT;

ALTER TABLE budget_import_category_groups ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0;

ALTER TABLE budget_import_categories ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0;
ALTER TABLE budget_import_categories ADD COLUMN goal_def TEXT;
ALTER TABLE budget_import_categories ADD COLUMN cleanup_def TEXT;
ALTER TABLE budget_import_categories ADD COLUMN template_settings TEXT;

ALTER TABLE budget_import_payees ADD COLUMN category TEXT;

ALTER TABLE budget_import_transactions ADD COLUMN parent_id TEXT;
ALTER TABLE budget_import_transactions ADD COLUMN cleared INTEGER NOT NULL DEFAULT 1;
ALTER TABLE budget_import_transactions ADD COLUMN pending INTEGER NOT NULL DEFAULT 0;
ALTER TABLE budget_import_transactions ADD COLUMN reconciled INTEGER NOT NULL DEFAULT 0;
ALTER TABLE budget_import_transactions ADD COLUMN schedule TEXT;
ALTER TABLE budget_import_transactions ADD COLUMN raw_synced_data TEXT;

CREATE TABLE budget_records (
  table_name TEXT NOT NULL,
  record_key TEXT NOT NULL,
  row_json TEXT NOT NULL,
  PRIMARY KEY (table_name, record_key)
);

CREATE TABLE budget_import_records (
  import_id TEXT NOT NULL,
  table_name TEXT NOT NULL,
  record_key TEXT NOT NULL,
  row_json TEXT NOT NULL,
  PRIMARY KEY (import_id, table_name, record_key)
);

CREATE INDEX budget_records_table ON budget_records(table_name);
CREATE INDEX budget_import_records_table
  ON budget_import_records(import_id, table_name);
