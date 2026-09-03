-- This migration is forward-only. Add a new numbered file for every schema
-- change so Wrangler can apply the same ordered history to every D1 database.

CREATE TABLE users (
  id TEXT PRIMARY KEY,
  user_name TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL DEFAULT 'BASIC' CHECK (role IN ('BASIC', 'ADMIN')),
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  owner INTEGER NOT NULL DEFAULT 0 CHECK (owner IN (0, 1)),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE auth_methods (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  method TEXT NOT NULL,
  credential TEXT NOT NULL,
  metadata TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (user_id, method)
);

CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  auth_method TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE budget_files (
  id TEXT PRIMARY KEY,
  current_group_id TEXT,
  lifecycle_revision INTEGER NOT NULL DEFAULT 0,
  snapshot_revision INTEGER NOT NULL DEFAULT 0,
  snapshot_key TEXT,
  snapshot_checksum TEXT,
  sync_version INTEGER,
  encryption_meta TEXT,
  encryption_key_id TEXT,
  encryption_salt TEXT,
  encryption_test TEXT,
  name TEXT,
  owner_id TEXT REFERENCES users(id),
  deleted_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK (
    (snapshot_key IS NULL AND snapshot_checksum IS NULL) OR
    (snapshot_key IS NOT NULL AND snapshot_checksum IS NOT NULL)
  )
);

CREATE TABLE file_access (
  file_id TEXT NOT NULL REFERENCES budget_files(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (file_id, user_id)
);

CREATE TABLE server_prefs (
  key TEXT PRIMARY KEY,
  value TEXT,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE secrets (
  name TEXT PRIMARY KEY,
  encrypted_value BLOB NOT NULL,
  key_version INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- Importers record the source migration checksum they validated. Wrangler
-- separately records which files it has applied to D1.
CREATE TABLE schema_migrations (
  source TEXT PRIMARY KEY,
  checksum TEXT NOT NULL,
  applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE import_runs (
  id TEXT PRIMARY KEY,
  source_fingerprint TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('started', 'verified', 'failed')),
  started_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  completed_at TEXT,
  details TEXT
);

CREATE INDEX auth_methods_user_id ON auth_methods(user_id);
CREATE INDEX sessions_user_id ON sessions(user_id);
CREATE INDEX sessions_expires_at ON sessions(expires_at);
CREATE INDEX budget_files_owner_id ON budget_files(owner_id);
CREATE INDEX budget_files_active ON budget_files(deleted_at) WHERE deleted_at IS NULL;
CREATE INDEX file_access_user_id ON file_access(user_id);
CREATE INDEX import_runs_source_fingerprint ON import_runs(source_fingerprint);
