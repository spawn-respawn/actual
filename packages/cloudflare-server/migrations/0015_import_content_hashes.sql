-- Record canonical content hashes for staged and committed budgets so imports
-- can verify that every copied row survived the destination write.
ALTER TABLE import_runs ADD COLUMN source_content_hash TEXT;
ALTER TABLE import_runs ADD COLUMN destination_content_hash TEXT;
