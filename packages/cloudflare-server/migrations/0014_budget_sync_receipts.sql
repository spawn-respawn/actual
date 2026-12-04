-- Keep receipts independent of budget_records so a snapshot import does not
-- make a previously accepted offline operation eligible for replay.
CREATE TABLE budget_sync_receipts (
  operation_id TEXT PRIMARY KEY,
  fingerprint TEXT NOT NULL,
  revision INTEGER NOT NULL
);
