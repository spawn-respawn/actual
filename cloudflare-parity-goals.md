# Cloudflare Parity Goals

This is the implementation backlog for moving Actual hosting from the current
single-user D1 MVP toward functional parity with the existing Node server.

The current implementation intentionally supports one owner, one budget, and a
small JSON API without the full sync protocol. Checkboxes should only be marked
after the behavior is implemented and covered by tests.

## Immediate MVP Completion

- [x] Identify Cloudflare deployments with an explicit health-response marker.
- [x] Fix transaction hydration field mapping, including `imported_description`, description, error, type, and location fields.
- [x] Preserve all listed persisted budget tables through D1 import, snapshot reads, and local hydration.
- [ ] Load the canonical hosted budget in a fresh browser with no local budget.
- [ ] Add hosted budget discovery and selection, including `/list-user-files` compatibility where needed.
- [ ] Move the CLI import path to the staging and atomic commit workflow.
- [ ] Validate foreign keys, source integrity, row counts, and content hashes during import.
- [ ] Add verified backup and restore steps before any remote import.
- [ ] Complete D1 export and the documented path to immutable R2 snapshots.
- [ ] Configure the production D1 ID, Worker secrets, migrations, assets, and deployment environment.
- [ ] Add deployed browser coverage for load, mutation, reload, import, export, and rollback.
- [ ] Complete a production-like migration rehearsal and cutover runbook.

## Canonical Data Parity

- [x] Inventory every persisted Actual budget table and field against the current local schema.
- [x] Add account groups and account metadata such as reconciliation, sync source, last sync, and bank status.
- [x] Add category hidden state, goal definitions, cleanup definitions, and template settings.
- [ ] Add category-group hidden state and remove the incorrect unique-name constraint.
- [x] Add transaction fields including parent IDs, schedules, cleared/pending/reconciled state, and raw sync data.
- [x] Preserve budget allocations, carryover, zero-budget months, zero budgets, and reflect budgets.
- [x] Preserve notes, preferences, tags, rules, schedules, schedule templates, and custom reports.
- [x] Preserve banks, category mappings, payee mappings, dashboard data, and other persisted metadata.
- [x] Extend SQLite export, D1 import, snapshot reads, hydration, and verification for every supported table.
- [ ] Define handling for data that exceeds D1 statement, parameter, row, or payload limits.

## Mutation Semantics

- [ ] Replace physical deletes with Actual-compatible tombstones.
- [ ] Preserve payee mappings, merge behavior, and transfer-payee protections.
- [ ] Match category and category-group deletion behavior, including transfer IDs.
- [ ] Match account close behavior, including balance transfers, bank-sync unlinking, and cleanup.
- [ ] Match account, category, and group ordering semantics for scoped collections.
- [ ] Add existence, ownership, relationship, and field validation for every mutation.
- [ ] Forward all persisted mutation types from the browser bridge, not only accounts, categories, groups, payees, and transactions.
- [ ] Add mutation retries, failure reporting, and local-to-canonical reconciliation.
- [ ] Add revision checks or Durable Object serialization for concurrent tabs and devices.

## Actual Server API Parity

- [ ] Port account bootstrap, login, validation, password change, session, and logout behavior.
- [ ] Port file listing, upload, download, reset, rename, delete, access, and key metadata APIs.
- [ ] Port the `/sync` protocol with binary parsing, timestamp handling, Merkle state, and conflict resolution.
- [ ] Implement per-budget or per-sync-group Durable Objects for serialized sync state.
- [ ] Port admin user management, sharing, ACLs, ownership transfer, and access revocation.
- [ ] Port server preferences, mode, info, and metrics endpoints with compatible response shapes.
- [ ] Port secret management with encrypted, versioned integration credentials.
- [ ] Port OpenID/OAuth flows with durable callback state.
- [ ] Port GoCardless, SimpleFIN, Pluggy, Akahu, and Enable Banking integrations using Worker-compatible APIs.
- [ ] Port the CORS proxy with strict origin allowlists and Cloudflare caching.

## Authentication And Operations

- [ ] Replace the static single-user bearer token with persisted users, auth methods, sessions, and revocation.
- [ ] Preserve bcrypt and Argon2id login compatibility during migration.
- [ ] Add Worker-native password hashing, session expiry, token rotation, and forced re-login at cutover.
- [ ] Add edge rate limiting for login, import, upload, and mutation endpoints.
- [ ] Add request IDs, structured errors, logs, metrics, alerts, and failure instrumentation.
- [ ] Add Cron or Durable Object alarm jobs for session cleanup, import cleanup, and snapshot cleanup.
- [ ] Add R2 immutable snapshots, backup retention, restore tooling, and orphan cleanup.
- [ ] Document deployment, migrations, secrets, backup, restore, incident response, and rollback procedures.

## Compatibility And Regression Coverage

- [ ] Verify normal Node-server behavior remains unchanged when the Cloudflare client helpers run.
- [ ] Add unit coverage for every client-to-Worker mutation mapping.
- [ ] Add repository coverage for all import, update, delete, merge, ordering, tombstone, and validation semantics.
- [ ] Add import fixtures containing realistic budget allocations, splits, schedules, rules, tags, and metadata.
- [ ] Add source/destination count, relationship, hash, timestamp digest, and Merkle verification tests.
- [ ] Add fresh-browser, reload, offline/local-first, and stale-local-state browser tests.
- [ ] Add concurrent mutation and multi-device sync tests.
- [ ] Add desktop Electron coverage for hosted configuration and fallback behavior.
- [ ] Add production-like migration, backup, restore, and rollback rehearsal tests.

## Reference Scope

- `cloudflare-workers-port-spec.md` defines the staged MVP, full-parity, and post-MVP task lists.
- `cloudflare-hosting-findings.md` documents the current Node server's persistence, protocol, auth, and integration dependencies.
- Full `/sync`, multi-user sharing, provider integrations, OpenID, R2 snapshots, and the CORS proxy are intentionally deferred from the first useful single-user deployment, but remain required for full server parity.
