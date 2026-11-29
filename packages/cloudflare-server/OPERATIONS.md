# Cloudflare MVP Operations

These procedures apply to the single-user Cloudflare MVP. Do not run a remote
import while the legacy server can still write to the source budget.

## Run locally (D1 only)

From the repository root, apply the migrations and optionally import the
checked-in test budget into the local database. Import replaces the local D1
budget; skip it if you already have data you want to keep.

```bash
corepack yarn workspace @actual-app/cloudflare-server migrations:local
corepack yarn workspace @actual-app/cloudflare-server import:sqlite -- packages/api/mocks/budgets/test-budget/db.sqlite
corepack yarn workspace @actual-app/cloudflare-server start --port 8788
```

In a second terminal, serve the web app separately:

```bash
CLOUDFLARE_DEV_ORIGIN=http://127.0.0.1:8788 BROWSER=none corepack yarn start
```

Open http://localhost:3001 in a fresh browser profile and enter
`development-token` when prompted. Vite forwards `/health`, `/list-user-files`,
and `/budget/*` on the same origin. The Worker serves only API responses and
persists D1 locally under `.wrangler/state`; it does not need R2, the legacy
Node sync server, or a frontend build. The web app still uses the core browser
worker and its SQLite/Wasm assets for its local budget copy.

## Deploy the API Worker

Create the production D1 database and record its ID:

```bash
corepack yarn wrangler d1 create actual-cloudflare-server
```

Replace the production `database_id` in `wrangler.jsonc`, then apply the
migrations and secret. The production token must be at least 32 characters and
must not be committed:

```bash
corepack yarn wrangler d1 migrations apply DB --remote --env production --config packages/cloudflare-server/wrangler.jsonc
corepack yarn wrangler secret put SINGLE_USER_TOKEN --env production --config packages/cloudflare-server/wrangler.jsonc
corepack yarn deploy:cloudflare
```

Serve a separate `@actual-app/web` browser build with COOP/COEP headers and
route the same API paths to the Worker at the frontend origin. The API deploy
command does not publish the frontend or configure that routing.

## Backup

Create and verify a backup immediately before a remote import:

```bash
corepack yarn workspace @actual-app/cloudflare-server backup:d1 backups/pre-cutover.sql --remote
```

Keep both `pre-cutover.sql` and `pre-cutover.sql.sha256` outside the repository.
The backup script refuses to report success for an empty export.

## Import

Stop all legacy writers, copy the source database to a protected location, and
run the remote importer with the verified backup path:

```bash
corepack yarn workspace @actual-app/cloudflare-server run import:sqlite -- /path/to/account.sqlite --remote --backup=backups/pre-cutover.sql
```

The importer validates source foreign keys, stages all rows under an import ID,
commits the replacement atomically, and verifies destination counts. It leaves
the backup files in place if a later verification step fails.

## Optional R2 Snapshot (not part of the D1-only setup)

Use the D1 backup and restore commands for the MVP. The optional snapshot
endpoints require an explicit `SNAPSHOTS` R2 binding, which is not configured
for either local development or production. With that binding, an
authenticated operator can create an immutable snapshot:

```bash
curl -X POST https://actual.example.com/budget/snapshot/export \
  -H "Authorization: Bearer $SINGLE_USER_TOKEN"
```

The response contains the R2 key, SHA-256 checksum, and D1 snapshot revision.
Restore only a key under `budgets/hosted-budget/snapshots/`:

```bash
curl -X POST https://actual.example.com/budget/snapshot/restore \
  -H "Authorization: Bearer $SINGLE_USER_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"key":"budgets/hosted-budget/snapshots/<revision>-<random>.json"}'
```

Restore verifies the object checksum before replacing D1 data.

## Cutover And Rollback

1. Announce a write freeze and stop the legacy server.
2. Run a local import rehearsal and inspect all counts.
3. Create the verified remote D1 backup.
4. Apply production migrations and run the remote import.
5. Exercise `/health`, `/list-user-files`, snapshot load, mutation, reload, and export.
6. Route the hostname to the Worker while keeping the legacy server read-only.
7. If verification fails, restore the D1 backup with `restore:d1`, or route DNS back to the read-only legacy server.
8. Never resume legacy writes while Cloudflare has accepted writes; rollback must happen before the write freeze is lifted.
