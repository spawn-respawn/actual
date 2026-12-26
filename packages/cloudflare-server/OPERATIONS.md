# Cloudflare MVP Operations

These procedures apply to the single-user Cloudflare MVP. Do not run a remote
import while the legacy server can still write to the source budget.

## Run the original Actual UI on Astro (local demo)

From the repository root, build the browser bundle if it is not already built:

```bash
npm run build:browser
npm run start:spa-demo --workspace=@actual-app/cloudflare-server
```

Open http://127.0.0.1:4325 and select **Try the demo**. Astro serves the original
React app and its existing assets, including on a direct visit to `/budget`.
Requests under `/api/` still go to Astro. This is a local development mode:
the original UI uses browser SQLite and does not read your imported D1 budget.

## Develop the React SPA on Astro

After applying the local migrations and building the browser bundle, run:

```bash
npm run start:astro-spa --workspace=@actual-app/cloudflare-server
```

Open http://127.0.0.1:4322/d1/budget. Astro watches server code. For React
changes, run the browser build watcher in a second terminal and refresh after
it finishes rebuilding:

```bash
npm run build:browser --workspace=@actual-app/web -- --watch
```

The browser watcher rebuilds the bundle; it does not run another HTTP server
or provide React Fast Refresh.

## Preview the built React SPA on Astro

After building the browser app, run from the repository root:

```bash
npm run build:astro-spa --workspace=@actual-app/cloudflare-server
npm exec --workspace=@actual-app/cloudflare-server -- astro preview
```

Open `/d1/budget` on the preview URL after applying the local D1 migrations
below. Sign in with the owner token. The original desktop and mobile budget
components use Astro's budget month, allocation, and envelope movement
endpoints without starting browser SQLite. Use an imported budget or create
categories in the Astro ledger first. The local-first demo at `/budget` is
unchanged.

The React SPA connects the budget grid, category and group creation and updates,
note editing, registers, reports, and schedules to D1. The register at
`/d1/accounts` and `/d1/accounts/:id` saves transactions, splits, transfers,
and account changes to D1. Reports include Net Worth, Cash Flow, custom report
definitions, saved filters, dashboard pages and widget layouts, and typed
transaction queries supporting sum, count, average, minimum, maximum, and
running-balance calculations plus budget-record metadata aggregates. Arbitrary
AQL expressions outside that typed query surface remain unsupported. Schedules
can be created, edited, completed, and deleted from the original desktop and
mobile UI. Recurrence previews and posting use Actual's daily, weekly, monthly,
and yearly rules, including monthly patterns, weekend adjustments, and
recurrence end limits. Eligible transactions can be posted manually on their
scheduled date.

The Astro Worker has a Cloudflare Cron Trigger every 15 minutes. It checks
automatic schedules against the UTC calendar date, posts due and missed
occurrences in bounded batches, and continues any backlog on subsequent
invocations. Listing schedules is read-only. The trigger needs the same
`DB` binding as the Astro web app; do not enable it on a database the legacy
app can still write to. If deploying with a custom Worker configuration, carry
over the Astro Worker entry point and the cron trigger from
`wrangler.astro.jsonc`. Posting supports paired transfers between open accounts
and split schedule rules using fixed amounts, fixed percentages, formulas, and
remainders. Creating split schedule rules in the SPA is not supported yet.

The React budget supports category reordering and reassignment, copying and
zeroing allocations, spending averages, carryover controls, and holding funds.
The register supports sorting and cleared-balance reconciliation. Budget
preferences, payee changes and tags are stored in D1. The React register
can create and delete splits and paired transfers. Its statement import
dialog supports CSV/TSV, QIF, OFX/QFX, and CAMT XML. Duplicate matching uses
bank IDs or exact date, amount, and payee. Apply migration
`0012_register_history.sql` before starting the updated app. Register undo
and redo retain up to 50 actions; unrelated budget writes invalidate the
current history to prevent undo from overwriting newer changes. Goal templates,
rules, and rule formula actions support the hosted D1 budget; template rule
actions and browser file management still need SPA work. Bank sync and
multi-user parity remain deferred. Do not use this preview for a production
cutover.

Use `build:astro` (without `-spa`) for the standalone D1 ledger instead.
To run the SPA smoke test, set `ACTUAL_ASTRO_SPA_TEST_URL` and `E2E_START_URL`
to the local preview URL, then run:

```bash
npm run playwright --workspace=@actual-app/web -- test cloudflare-astro-spa.e2e.test.ts --workers=1
```

To cover the Schedules import flow, run just the schedule test with
`ACTUAL_ASTRO_SCHEDULE_IMPORT_TEST=1` and `-g 'imported D1 schedules'`.
This test replaces the budget, so only point it at a disposable local database.

## Run the Astro ledger locally (D1 only)

Use the repo's Node version (24.18.1), or Node 22.23.4 or newer. From the
repository root:

```bash
npm run migrations:local --workspace=@actual-app/cloudflare-server
npm run start:astro --workspace=@actual-app/cloudflare-server
```

If a running dev server reports a missing file under `node_modules/.vite/deps_ssr`,
stop it and start it again. New Astro dev processes use isolated Vite caches.

Open http://127.0.0.1:4322 and sign in with `development-token`. Astro uses the
same local D1 as the importer. If you already imported a budget, no second
import is needed. The ledger reads accounts and recent transactions directly
from D1. Creating an account writes its opening balance in the same D1 batch.
The app serves HTML, theme CSS, a font, and a small register interaction
script. It does not load React, browser SQLite, or the Node sync server.
The home page opens the current budget month. Use `/budget/YYYY-MM` for a
specific month and the calendar controls for one, two, or three months.
Registers are at `/accounts` and `/accounts/:id`. Select a category’s
**Budgeted** amount to edit the allocation for that month. In an envelope
budget, open **Move money** to move funds between expense categories or to
and from **To Budget**. Choose the cover action to cover an overspent category
or an overbudgeted month. Leave the amount blank to cover as much as possible.
Successful moves and covers are appended to **Month notes** in the month summary.

The Astro endpoint `GET /api/budget/month?month=YYYY-MM` returns the same
read-only projection as JSON, with signed amounts in cents and month notes in `note`. Use a signed-in
owner cookie or the configured owner token as `Authorization: Bearer …`.
To set an allocation programmatically, send `PUT /api/budget/allocation` with
the bearer token and a JSON body such as
`{"month":"2027-01","category":"category-id","mode":"envelope","amount":12500}`.
The amount replaces the existing allocation and is expressed in signed cents.
To move money between envelope categories, send `POST /api/budget/move` with
the bearer token and a JSON body such as
`{"month":"2027-01","from":"food-id","to":"clothes-id","amount":500}`.
Use `"to-budget"` for either endpoint when moving to or from **To Budget**.
For cover actions, add `"action":"cover"` and omit `amount` to cover as much as
possible, or pass a positive amount in cents for a partial cover. The API
returns the amount actually moved. An unavailable move returns `409` without
changing allocations; none of these actions changes bank transactions.
Open **Manage categories** from the budget grid to maintain its categories and
groups. Use `GET /api/budget/categories` to list them, or `POST` to that path
with the bearer token and a change such as
`{"entity":"group","operation":"create","name":"Household"}`. Supported
operations are `create`, `rename`, `hide`, `show`, `up`, `down`, `delete`, and
`move` (categories only). Changes to existing items take `id`; category
creation and moves take `groupId`. To delete a category with history, use
**Reassign and delete**, or pass `transferId` with the `delete` operation.
The destination must be a category of the same type. To delete a non-empty
expense group, use **Reassign and delete group** and choose an expense category
outside the group. The same `transferId` parameter works for group deletion.
Select a category’s **Spent** or **Activity** amount to see the transactions
behind it. The owner-authenticated endpoint
`GET /api/budget/activity?month=YYYY-MM&category=category-id&page=1` returns
the category total and up to 50 transactions per page. Apply the latest D1
migration before running this version.
These budget-grid endpoints are on the Astro server, not the separate API Worker.

Astro also serves the existing hosted Worker API under `/api`:

| Method | Astro path                                                     |
| ------ | -------------------------------------------------------------- |
| GET    | `/api/health`, `/api/list-user-files`                          |
| GET    | `/api/budget/transactions`, `/api/budget/snapshot`             |
| PATCH  | `/api/budget/transactions/:id`                                 |
| POST   | `/api/budget/transactions/batch`, `/api/budget/entities/batch` |
| POST   | `/api/budget/import`, `/api/budget/import/commit`              |
| POST   | `/api/budget/snapshot/export`, `/api/budget/snapshot/restore`  |

These routes retain the hosted API’s request and response formats. Except
for `/api/health`, use the configured owner token as `Authorization: Bearer …`
or `X-ACTUAL-TOKEN`. Snapshot export and restore still require an optional
`SNAPSHOTS` R2 binding. The standalone Worker keeps its original paths without
`/api`; existing clients and import commands do not need to change.

This is a local single-owner prototype, not a full Actual replacement. Do
not deploy with the development token. In the register, select a transaction's
date to edit it in place or click its cleared indicator to toggle its status.
Use the arrow keys to move through the table, Enter to edit, and Escape to
cancel. Select individual rows or use the header checkbox to apply a cleared
status to editable rows on the current page.
Use **Split transaction** on an ordinary register entry to convert it to a
split, or select an existing split’s date to edit it. Add or remove lines as
needed; at least two lines must add up to the original transaction total.
In an open account, use **Add transfer** to send money to another
open account. Transfers across the budget boundary require a category on the
on-budget side. For a linked transfer, select its date to change the date and
amount on both accounts, the notes on the selected side, or either account.
Changing an account clears that entry’s cleared status. Opening balances, reconciled and pending
transactions, and closed-account transactions are not editable here. In an
open account, choose **Reconcile**, check the cleared balance through the
statement date, and enter the statement ending balance. A mismatch leaves
the account unchanged.

Use **Import statement** in an open account to import a CSV with `Date`
(`YYYY-MM-DD`) and signed `Amount` columns, plus optional `Payee` and `Notes`.
Imports are limited to 250 rows and 24 KB. Entries start uncleared and
uncategorized. Identical statements cannot be imported twice into the same
account, but overlapping files are not matched against existing transactions.
**Undo statement import** is available only before the next budget write.
The register can also undo its latest native write (including transaction,
transfer, split, cleared-status, and reconciliation changes) until another
budget write occurs. This is single-step undo, not an undo/redo history.
Apply migrations `0010_statement_imports.sql` and `0011_register_undo.sql`.
See the [UI parity tracker](ASTRO-UI-PARITY.md) for remaining workflows.

For an isolated write test, initialize a separate database with
`migrations:local --persist-to /absolute/test/state` and start Astro with
`ACTUAL_D1_STATE=/absolute/test/state`. `import:sqlite` and `restore:d1`
also honor `ACTUAL_D1_STATE` for local operations.

For an isolated backup and restore rehearsal, set `ACTUAL_D1_EXPORT_CONFIG`
to a temporary Wrangler config with the same local D1 binding and database
ID. Wrangler export reads `.wrangler/state` relative to that config; link
that directory to your isolated state. Restore into a **fresh** state
path, not over an initialized database. The local restore prepares the
schema before inserting data and keeps the original verified backup intact.
Compare account balances and counts and run `PRAGMA foreign_key_check`
against the restored database before using it.

## Run the checkpointed React client locally (D1 only)

From the repository root, apply the migrations and optionally import the
checked-in test budget into the local database. Import replaces the local D1
budget; skip it if you already have data you want to keep.

```bash
npm run migrations:local --workspace=@actual-app/cloudflare-server
npm run import:sqlite --workspace=@actual-app/cloudflare-server -- packages/api/mocks/budgets/test-budget/db.sqlite
npm run start --workspace=@actual-app/cloudflare-server -- --port 8788
```

In a second terminal, serve the web app separately:

```bash
CLOUDFLARE_DEV_ORIGIN=http://127.0.0.1:8788 BROWSER=none npm start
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
npm exec -- wrangler d1 create actual-cloudflare-server
```

Replace the production `database_id` in `wrangler.jsonc`, then apply the
migrations and secret. The production token must be at least 16 characters and
must not be committed:

```bash
npm exec -- wrangler d1 migrations apply DB --remote --env production --config packages/cloudflare-server/wrangler.jsonc
npm exec -- wrangler secret put SINGLE_USER_TOKEN --env production --config packages/cloudflare-server/wrangler.jsonc
npm run deploy:cloudflare
```

Serve a separate `@actual-app/web` browser build with COOP/COEP headers and
route the same API paths to the Worker at the frontend origin. The API deploy
command does not publish the frontend or configure that routing.

## Deploy the production frontend and same-origin API

For an existing deployment, run `npm run deploy:production` from the repository
root with Wrangler authenticated. The first run asks for the production HTTPS
origin for the `/api/health` check and remembers it after success. Set
`ACTUAL_PRODUCTION_URL` to override it or run non-interactively. The URL
does not change which Worker or D1 database Wrangler deploys to.

The command verifies configuration and migration checksums, builds the browser
and Astro Worker, and runs Wrangler's dry run before touching D1. It backs up
remote D1, applies pending migrations, publishes the Worker, and checks health.
Backups and checksums are stored under `~/.actual/cloudflare/actual-budget/backups/`.
These SQL files are unencrypted. Protect them and manage retention manually.
A failed health check does not roll back the deployment.

Use `npm run deploy:production -- --dry-run` to verify and build without
accessing production D1 or publishing.

For first-time setup, the Astro Worker hosts the built React SPA, the Astro
ledger, and the hosted API under one origin. Build the browser bundle first,
verify the production config, apply migrations, set the owner-token secret,
and deploy:

```bash
npm run build:browser
npm run check:production --workspace=@actual-app/cloudflare-server
npm exec -- wrangler d1 migrations apply DB --remote --config packages/cloudflare-server/wrangler.astro-production.jsonc
npm exec -- wrangler secret put SINGLE_USER_TOKEN --config packages/cloudflare-server/wrangler.astro-production.jsonc
npm run deploy:astro-production --workspace=@actual-app/cloudflare-server
```

`wrangler.astro-production.jsonc` uses the same production D1 database id as
`wrangler.jsonc`, sets `ENVIRONMENT=production`, keeps Worker secrets out of
variables, and runs the schedule cron. Its static assets binding serves hashed
assets from the same origin while `/api/*` stays on the Worker. Attach the
production hostname or custom route to the `actual-budget` Worker in the
Cloudflare dashboard (or add it to the generated deploy config).

## Worker account API

The Worker exposes the compatible `/account` endpoints backed by D1:
`/needs-bootstrap`, `/login-methods`, `/bootstrap`, `/login`, `/validate`,
`/change-password`, `/server-prefs`, and `/logout`. New passwords use PBKDF2
via Web Crypto; legacy bcrypt and Argon2id credentials are verified and
upgraded to the Worker-native format on successful login. Sessions store only
token hashes and rotate on each login; set `SESSION_TTL_SECONDS` to enable a
finite session lifetime (the default matches the Node server's non-expiring
sessions). Failed login and bootstrap attempts are durable-rate-limited to five
per 15 minutes per client IP in `auth_rate_limits`. The hosted budget UI still
uses the configured owner token until the client auth migration is wired in.

## CORS proxy

The Worker serves the plugin-store proxy at `/cors-proxy` (and `/api/cors-proxy`
in the Astro deployment). It authorizes either a persisted session token or the
configured `SINGLE_USER_TOKEN`, accepts only `GET` and `HEAD` proxy requests,
and enforces the plugin-store repository allowlist plus GitHub API,
raw-content, and release URL patterns. Private, loopback, link-local, and
single-label hosts are blocked before fetch, redirects are revalidated, and
only `GET`/`HEAD` responses are proxied. Incoming browser origins must match
the request origin; add other trusted origins with a comma-separated
`CORS_PROXY_ALLOWED_ORIGINS`. Set `CORS_PROXY_ENABLED=false` to close the route,
`CORS_PROXY_ALLOWLIST_URL` to override the plugin-store allowlist URL,
`CORS_PROXY_ALLOWLIST_TTL_SECONDS` to change its cache lifetime, and
`GITHUB_TOKEN` as a Worker secret for GitHub API/raw/release requests. Successful
responses from cacheable `GET` requests use the Cloudflare Cache API and
`Cache-Control: public, max-age=300`.

## Server metadata and observability

`/mode` returns the runtime mode as plain text, `/info` returns the compatible
`{ build: { name, description, version } }` shape, and `/metrics` returns
`{ mem, uptime, runtime, requests, errors, byStatus, byRoute, failures }`.
The same endpoints are available under `/api/` in the Astro deployment.
Every response carries `X-Request-Id` (accepts a valid caller-supplied value or
generates one). Structured `http_request` logs include request id, route,
status, and duration; production request logging is enabled when
`ENVIRONMENT=production` or `LOG_REQUESTS=true`. Server failures log a
structured `request_failure` event; `request_failure` and `http_request` fields
are intended for Cloudflare Workers Logs/Observability alerts. Metrics counters are
per-isolate; use Workers Observability or an Analytics Engine binding for
cross-isolate dashboards.

## Local sync, files, secrets, and auth migration

The `/sync` API now includes the file metadata and blob routes plus the
per-sync-group `SyncGroup` Durable Object. Resetting or deleting a file clears
its Durable Object message/Merkle state. Uploaded files use the R2 `FILES`
binding when configured, falling back to `SNAPSHOTS`. The browser bridge
forwards persisted mutation families through `/budget/import/tables/commit`
instead of rebuilding the whole budget for every command.

Encrypted integration credentials are managed through `/secret` and
`/secret/:name`. Set `SECRET_ENCRYPTION_KEYS` to a JSON version map of base64
32-byte AES-GCM keys and `SECRET_KEY_VERSION` to the active version; older
versions remain readable for rotation. Development without explicit keys
derives a local-only key from `SINGLE_USER_TOKEN`. Global secrets require an
admin session; per-file secrets use `X-Actual-File-Id` and require the file
owner or an admin.

Persisted sessions are the primary `/account` and `/budget` auth path. The
legacy `SINGLE_USER_TOKEN` fallback remains available for local UI/tests and
can be removed from an environment with
`DISABLE_LEGACY_SINGLE_USER_TOKEN=true`.

## D1 limits

The hosted API enforces D1-safe limits instead of letting oversized writes fail
inside D1. Import and mutation batches are limited to 90 rows, and a row or
string value larger than the 2 MiB D1 row limit is rejected with HTTP 413.
Statements stay below D1's 100 KB SQL and 100-parameter limits; payee merges,
category reassignment validation, and import verification page or chunk
queries. The CLI importer rejects source foreign-key violations and oversized
rows, verifies destination relationships and counts, and compares canonical
SHA-256 content hashes before marking an import verified. Data that does not
fit these limits must be split into a new budget or kept in R2 snapshots rather
than silently truncated. Apply migration `0015_import_content_hashes.sql`
before importing into an existing database.

## Backup

Create and verify a backup immediately before a remote import:

```bash
npm run backup:d1 --workspace=@actual-app/cloudflare-server -- backups/pre-cutover.sql --remote
```

Keep both `pre-cutover.sql` and `pre-cutover.sql.sha256` outside the repository.
The backup script refuses to report success for an empty export.

## Import

Stop all legacy writers, copy the source database to a protected location, and
run the remote importer with the verified backup path:

```bash
npm run import:sqlite --workspace=@actual-app/cloudflare-server -- /path/to/account.sqlite --remote --backup=backups/pre-cutover.sql
```

The importer validates source foreign keys, stages all rows under an import ID,
commits the replacement atomically, and verifies destination counts,
destination relationships, and canonical SHA-256 content hashes. The browser
`/budget/import/commit` path performs the same staged relationship and content
hash checks before copy. A failed verification leaves the import run in
`started` status with staging rows intact so the commit can be retried after
fixing the source. The backup files are left in place if a later verification
step fails.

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

## Rehearse migration, backup, restore, and rollback

Run the production-like rehearsal against an isolated local D1 state. It
applies all migrations, imports a SQLite source, verifies content hashes,
creates a checksummed backup, mutates the live state, restores the backup into a
fresh D1 state, and verifies the restored hash and revision:

```bash
npm run rehearse:migration --workspace=@actual-app/cloudflare-server
```

Pass a source path to rehearse with a different budget database. The script
uses temporary state directories and removes them when it finishes.

## Local incident response

For local incidents, inspect `/metrics` and structured `http_request` /
`request_failure` logs using the response `X-Request-Id` to correlate a failing
request. Stop writes by taking the Worker/Astro process offline or setting
`CORS_PROXY_ENABLED=false` as appropriate, preserve the affected local D1/R2
state directories, and restore a verified backup with `restore:d1` into a fresh
state before restarting. Use `rehearse:migration` to validate the restore path
and `revoke:sessions` to force fresh sign-in after credential/session issues.

## Cutover And Rollback

1. Announce a write freeze and stop the legacy server.
2. Run `npm run rehearse:migration --workspace=@actual-app/cloudflare-server` and inspect all counts and hashes.
3. Create the verified remote D1 backup.
4. Apply production migrations and run the remote import.
5. Exercise `/health`, `/list-user-files`, snapshot load, mutation, reload, and export.
6. Route the hostname to the Worker while keeping the legacy server read-only.
7. If verification fails, restore the D1 backup with `restore:d1`, or route DNS back to the read-only legacy server.
8. Never resume legacy writes while Cloudflare has accepted writes; rollback must happen before the write freeze is lifted.
