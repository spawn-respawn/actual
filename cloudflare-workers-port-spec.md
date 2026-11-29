# Cloudflare Actual Worker Server Spec

**Status:** Draft for implementation

**Current target:** Single-user, Worker-native hosting with D1 as the initial
budget store. R2 remains the planned snapshot store once the data path is
working. Full multi-device sync is explicitly out of scope for the first useful
deployment.

## Goal

Replace the deployed Node/Docker server with a Cloudflare-native implementation
for one user and one budget. All hosted infrastructure runs on Cloudflare.
Worker code must be able to read and intentionally modify the canonical budget
data; preserving the multi-device sync server is not an initial requirement.

External identity providers and financial-provider APIs remain external network dependencies, but no hosting, database, filesystem, queue, or container runs outside Cloudflare.

## Scope

The initial production MVP supports:

- A single-user existing-server import and verified cutover.
- One authenticated owner and one canonical budget.
- Worker-side budget reads and intentional data mutations.
- D1-backed budget data for the initial implementation.
- A documented export path for moving snapshots to R2 later.
- A web client that can load and save the canonical budget without full sync.
- Health, info, mode, security headers, rate limiting, and observability.

Post-MVP parity covers:

- Multi-user accounts, sharing, and ACLs.
- Full `/sync` protocol compatibility, Merkle state, and conflict resolution.
- OpenID and financial-provider integrations.
- Secret management for integrations.
- CORS proxy.
- R2-backed immutable snapshot history and large-file support.
- Equivalent operational documentation and backup/export workflows.

## Non-Goals

- Implementing the full Actual sync protocol or CRDT/Merkle algorithm initially.
- Preserving the existing client-only encryption model in the first D1-backed
  implementation. Worker-side mutations operate on server-readable D1 rows.
- Supporting the Node server and Cloudflare server from the same runtime package.
- Copying legacy filesystem migration behavior into production Cloudflare migrations.

## Architecture

### Build and Development

The Cloudflare server uses Wrangler for local D1 and Worker deployment, and Vite with Cloudflare's plugin for Worker builds. The Worker is API-only. Run the existing web client separately; its Vite server proxies the Worker routes on the frontend origin when `CLOUDFLARE_DEV_ORIGIN` is set. See [the operations runbook](packages/cloudflare-server/OPERATIONS.md#run-locally-d1-only).

| Component                      | Cloudflare service               | Responsibility                                                                 |
| ------------------------------ | -------------------------------- | ------------------------------------------------------------------------------ |
| HTTP API and frontend routing  | Workers                          | Request handling, protobuf serialization, auth, ACL checks, headers, responses |
| Static web client              | Separate frontend host           | Serve the built desktop-client bundle and route API paths to the Worker        |
| Canonical budget data          | D1                               | Single-user accounts, categories, and transactions                             |
| Snapshot storage (later)       | R2                               | Immutable large budget snapshots and backup history                            |
| Write coordination (if needed) | Durable Objects                  | Serialize mutations while the D1-first path is being stabilized                |
| Cleanup and maintenance        | Cron Triggers and DO alarms      | Session cleanup, R2 orphan cleanup, migration/import maintenance               |
| Edge protection                | WAF and Cloudflare rate limiting | Login, upload, and endpoint abuse controls                                     |
| Logs and metrics               | Workers Observability            | Request failures, sync contention, hash migration and storage errors           |

To import an Actual SQLite database into the local D1 database, first stop any
writer that is using the source budget and run this from the repository root:

```bash
corepack yarn workspace @actual-app/cloudflare-server run import:sqlite -- /path/to/db.sqlite
```

The command is local-only by default. Use `--remote` only after applying the
production migrations and creating a verified backup:

```bash
corepack yarn workspace @actual-app/cloudflare-server run import:sqlite -- /path/to/db.sqlite --remote --backup=/path/to/pre-cutover.sql
```

The source SQLite file is opened read-only. The importer creates a verified
backup before a remote import, stages the core rows atomically, and preserves
the supported additional budget tables in D1; it never modifies the source
file.

For a production deployment, create the D1 database, put its ID in
`packages/cloudflare-server/wrangler.jsonc`, apply migrations, and set the
single-user token as a Wrangler secret:

```bash
corepack yarn wrangler d1 create actual-cloudflare-server
corepack yarn wrangler d1 migrations apply DB --remote --env production --config packages/cloudflare-server/wrangler.jsonc
corepack yarn wrangler secret put SINGLE_USER_TOKEN --env production --config packages/cloudflare-server/wrangler.jsonc
corepack yarn deploy:cloudflare
```

The browser import uses the same authenticated `/budget/import` endpoint when
the hosted Worker is serving the UI. It stores the token only in browser local
storage under `actual-cloudflare-token`; the token is never compiled into the
client bundle.

## Data Model

D1 owns the initial durable state:

- `users`
- `auth_methods`
- `sessions`
- `budget_files`
- `budget_accounts`
- `budget_category_groups`
- `budget_categories`
- `budget_payees`
- `budget_transactions`
- `file_access`
- `server_prefs`
- `secrets`
- `schema_migrations`
- `import_runs`

The initial implementation has one budget and stores its canonical records in
the `budget_*` tables. It does not persist sync groups or Merkle state. If
mutation concurrency requires coordination, one singleton Durable Object can
serialize writes without implementing the sync protocol.

The future R2 snapshot implementation will use immutable keys:

```text
budgets/{fileId}/snapshots/{snapshotRevision}-{random}.blob
```

The future R2 adapter will export the D1 tables to immutable objects and keep a
verified D1 revision pointer. It is not part of the live mutation path yet.

## Initial Compatibility Requirements

The first useful deployment must preserve:

- Authenticated access by the single owner.
- A stable canonical budget representation.
- Worker-side reads and intentional mutations.
- Import and export of the existing budget data.
- A load/save path used by the hosted web client.

## Authentication Strategy

The first deployment may use a single-owner authentication mechanism rather than
porting the complete multi-user password system. Mutation endpoints must require
authentication. Existing password compatibility becomes a migration requirement
only if the legacy account database is imported with its login flow.

For a later multi-user migration, the Worker must retain existing password usability:

- Detect legacy bcrypt and Argon2id records.
- Verify them using Workers-compatible WASM implementations.
- Rate-limit all login and password operations at the Cloudflare edge.
- On successful legacy login, atomically replace the stored hash with a versioned Worker-native password hash.
- Use a per-user random salt and Web Crypto PBKDF2-SHA-256 for new hashes unless an audited Workers-safe Argon2 implementation meets Worker resource limits.
- Revoke all existing sessions at cutover. This avoids preserving bearer tokens across an infrastructure migration.
- Retain legacy verification until all active accounts migrate or an explicitly documented reset deadline passes.

## Revised Single-User MVP

| ID        | Task                                                                                      | Depends On          | Done When                                                                 |
| --------- | ----------------------------------------------------------------------------------------- | ------------------- | ------------------------------------------------------------------------- |
| [x] CF-01 | Create the Cloudflare server workspace, Vite workflow, Wrangler config, and CI validation | None                | Worker builds and serves `/health` with local bindings                    |
| [x] CF-02 | Define Worker configuration, secrets, environment validation, and security headers        | CF-01               | No runtime filesystem/config-file dependency remains                      |
| [x] CF-03 | Create forward-only D1 migrations and the initial metadata repository                     | CF-01               | Empty environment initializes repeatably                                  |
| [x] CF-04 | Define the D1 budget schema and repository for core records                               | CF-03               | Accounts, categories, and transactions can be queried and mutated in D1   |
| [x] CF-05 | Implement single-owner authentication and mutation authorization                          | CF-03               | Only the configured owner can read or mutate the canonical budget         |
| [x] CF-06 | Implement Worker-side budget queries and intentional mutation operations                  | CF-04, CF-05        | Authenticated Worker code can inspect and change supported budget records |
| [x] CF-07 | Implement the minimum JSON API used by the hosted web client                              | CF-04, CF-05, CF-06 | Browser can query and mutate the single canonical budget without `/sync`  |
| [x] CF-08 | Build the local SQLite-to-D1 import path for the one legacy budget                        | CF-03, CF-04        | Existing budget data imports into the D1 relational representation        |
| [x] CF-09 | Add import verification and schema coverage                                               | CF-08               | Imported row counts and relationships are verified before cutover         |
| CF-10     | Add D1 export and a documented R2 snapshot migration path                                 | CF-04, CF-09        | D1 data can be exported and later copied to immutable R2 snapshots        |
| CF-11     | Add browser coverage for query, mutation, reload, and export                              | CF-05 through CF-07 | Hosted web client reflects Worker-side changes                            |
| CF-12     | Perform production migration rehearsal and cutover                                        | CF-10, CF-11        | Single budget works from Cloudflare with a verified rollback path         |

## Deferred Full-Parity Task List

| ID        | Task                                                                                                                                                       | Depends On          | Done When                                                                                                 |
| --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------- | --------------------------------------------------------------------------------------------------------- |
| [x] CF-01 | Create the Cloudflare server workspace, Vite and Cloudflare Vite plugin workflow, Wrangler config, local Miniflare workflow, and CI deployment validation  | None                | Worker builds and serves `/health` with D1, R2, and DO bindings                                           |
| [x] CF-02 | Define Worker configuration, secrets, environment validation, and production security headers                                                              | CF-01               | No runtime filesystem/config-file dependency remains                                                      |
| [x] CF-03 | Create forward-only D1 migrations for users, auth, sessions, files, sharing, preferences, import ledger, and encrypted-secret records                      | CF-01               | Empty environment can initialize repeatably with migration checksums                                      |
| [x] CF-04 | Implement D1 repository interfaces and migrate account, session, file, ACL, and preference logic from `better-sqlite3`                                     | CF-03               | Unit tests cover existing account and sharing behavior                                                    |
| CF-05     | Implement the password compatibility verifier, hash upgrade format, login rate limiting, bootstrap, login, validation, password change, and session expiry | CF-04               | Existing bcrypt and Argon2id fixtures log in and upgrade safely                                           |
| CF-06     | Implement the per-file SQLite Durable Object and exact message/Merkle persistence behavior                                                                 | CF-01               | Concurrent sync calls are serialized and protocol fixtures match the Node server                          |
| CF-07     | Implement Worker-native `/sync` protocol endpoints, authorization, binary parsing, and error compatibility                                                 | CF-04, CF-05, CF-06 | Existing sync integration tests pass against the Worker                                                   |
| CF-08     | Implement R2 snapshot upload, immutable revision commits, download streaming, metadata, reset fencing, rename, key metadata, and soft delete               | CF-04, CF-06, CF-07 | Interrupted upload/reset/sync race tests preserve a consistent file lifecycle                             |
| CF-09     | Implement `/admin` user management, sharing, ownership transfer, and access revocation                                                                     | CF-04, CF-05        | Owner, shared user, admin, disabled user, and revoked-user tests pass                                     |
| CF-10     | Build static web deployment and API routing with required COOP/COEP/CSP headers                                                                            | CF-01, CF-07        | Browser client creates, uploads, downloads, and syncs a budget                                            |
| CF-11     | Build the local import CLI for legacy volumes                                                                                                              | CF-03, CF-06, CF-08 | It imports `account.sqlite`, snapshots, group databases, users, sessions policy, and sharing data         |
| CF-12     | Add import verification                                                                                                                                    | CF-11               | Source/destination row counts, snapshot SHA-256 hashes, message timestamp digests, and Merkle state match |
| CF-13     | Add full protocol, concurrency, browser, and desktop end-to-end coverage                                                                                   | CF-05 through CF-10 | Web and Electron clients pass sync, reset, sharing, and concurrent-device tests                           |
| CF-14     | Add production operations: alarms, cleanup, backups/export, dashboards, alerts, and cutover/rollback runbook                                               | CF-11 through CF-13 | A rehearsal import and rollback complete against production-like data                                     |
| CF-15     | Perform production migration rehearsal and cutover                                                                                                         | CF-14               | Existing server data works from Cloudflare with a verified rollback window                                |

## Post-MVP Parity Tasks

| ID    | Task                                                                                             | Done When                                                             |
| ----- | ------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------- |
| CF-16 | Encrypt integration secrets using versioned application encryption keys stored as Worker secrets | Existing secrets are imported and never stored plaintext in D1        |
| CF-17 | Port OpenID with Workers-compatible OAuth/OIDC primitives                                        | Existing provider flows, callback state, and sessions work            |
| CF-18 | Port GoCardless, SimpleFIN, Pluggy, and Akahu using `fetch` adapters                             | Provider integration tests and real sandbox checks pass               |
| CF-19 | Port Enable Banking using Web Crypto, Durable Object callback state, and alarms                  | OAuth/callback/poll behavior works without process-local state        |
| CF-20 | Port CORS proxy with strict origin allowlists and Cloudflare cache                               | Plugin repository proxy behavior is secure and compatible             |
| CF-21 | Publish deployment, migration, backup, restore, and incident-response documentation              | An operator can deploy and restore without Node/Docker infrastructure |

## Cutover Plan

1. Put the legacy server in a short write freeze.
2. Run the importer against a consistent legacy data snapshot.
3. Verify snapshot hashes, user/file/access counts, per-group timestamp digests, and Merkle state.
4. Deploy Worker bindings, D1 schema, R2 bucket, and Durable Object migrations.
5. Route the Actual hostname to Cloudflare.
6. Require users to log in again, preserving passwords but revoking old sessions.
7. Keep the legacy volume read-only through the verification window.
8. Roll back DNS/routing only if the legacy instance remains read-only; do not attempt unsynchronized dual writes.
