# Actual Budget and Cloudflare-Only Hosting

**Research date:** 2026-09-03

## Executive Finding

Actual is **not close to being a drop-in Cloudflare Workers deployment**. It is
reasonably close at the platform-architecture level: Cloudflare has suitable
primitives for HTTP handling, static assets, relational metadata, per-budget
serialized state, encrypted object storage, scheduled work, and optional
WebSockets. The current implementation still assumes a long-lived Node process,
native Node modules, and a durable local filesystem. Those assumptions are
central to the server, not incidental adapters.

The lowest-risk conclusion is:

- Static web hosting on Cloudflare is low effort.
- Running the current Docker image in Cloudflare Containers is technically
  plausible, but is not a durable hosting solution by itself because Container
  disks are ephemeral.
- A true Cloudflare-only server requires a substantial server rewrite and a
  deliberate data migration. The existing Cloudflare package is a health-check
  and repository scaffold, not a working sync server.

This report uses repository source and official Cloudflare documentation only.
The existing `cloudflare-workers-port-spec.md` is treated as a design proposal,
not as evidence that the proposed features exist.

## Current Hosting Dependencies

### Runtime and deployment

The production server is an Express application. It starts an HTTP or HTTPS
Node server with `app.listen` or `https.createServer`, serves the built React
application from a local directory, and mounts the account, sync, admin,
secret, OpenID, bank-provider, and optional CORS-proxy applications
([`packages/sync-server/src/app.ts#L23-L73`](packages/sync-server/src/app.ts#L23-L73),
[`packages/sync-server/src/app.ts#L171-L233`](packages/sync-server/src/app.ts#L171-L233)).
The package declares Node `>=22` and depends on Express, `better-sqlite3`,
`argon2`, `bcrypt`, OpenID and bank-provider SDKs
([`packages/sync-server/package.json#L76-L132`](packages/sync-server/package.json#L76-L132)).

The supported self-hosting path is a Docker image exposing port 5006 and
mounting `./actual-data` at `/data`; the container healthcheck invokes a Node
script ([`packages/sync-server/docker-compose.yml#L1-L31`](packages/sync-server/docker-compose.yml#L1-L31)).
The production image is built from `node:22-bookworm`, installs native runtime
dependencies, creates `/data`, and runs `node build/app.js`
([`sync-server.Dockerfile#L1-L76`](sync-server.Dockerfile#L1-L76)).

### Server persistence

The server has three durable storage categories:

1. Account metadata is a SQLite file at
   `serverFiles/account.sqlite`
   ([`packages/sync-server/src/account-db.js#L15-L24`](packages/sync-server/src/account-db.js#L15-L24)).
2. Each sync group is a separate SQLite file at
   `userFiles/group-{groupId}.sqlite`. Its `messages_binary` table stores
   timestamp-keyed message contents and its `messages_merkles` table stores the
   Merkle tree ([`packages/sync-server/src/util/paths.ts#L20-L26`](packages/sync-server/src/util/paths.ts#L20-L26),
   [`packages/sync-server/src/sql/messages.sql#L2-L9`](packages/sync-server/src/sql/messages.sql#L2-L9)).
3. Each uploaded encrypted budget snapshot is a blob at
   `userFiles/file-{fileId}.blob`; file metadata, ownership, access, and
   encryption metadata remain in the account database
   ([`packages/sync-server/src/util/paths.ts#L20-L26`](packages/sync-server/src/util/paths.ts#L20-L26),
   [`packages/sync-server/src/app-sync/services/files-service.ts#L132-L188`](packages/sync-server/src/app-sync/services/files-service.ts#L132-L188)).

The filesystem and database wrapper are real local-file operations: the server
opens `better-sqlite3` by filename, uses synchronous transactions, and closes
the database after a group sync ([`packages/sync-server/src/db.js#L1-L57`](packages/sync-server/src/db.js#L1-L57),
[`packages/sync-server/src/sync-simple.js#L14-L24`](packages/sync-server/src/sync-simple.js#L14-L24),
[`packages/sync-server/src/sync-simple.js#L27-L93`](packages/sync-server/src/sync-simple.js#L27-L93)).
Configuration also discovers and loads files from local paths, including
`config.json`, the server-files directory, the user-files directory, and the
web root ([`packages/sync-server/src/load-config.js#L1-L28`](packages/sync-server/src/load-config.js#L1-L28),
[`packages/sync-server/src/load-config.js#L97-L119`](packages/sync-server/src/load-config.js#L97-L119),
[`packages/sync-server/src/load-config.js#L301-L321`](packages/sync-server/src/load-config.js#L301-L321)).

### Protocol and client behavior

The core sync endpoint is ordinary HTTP POST, not a server WebSocket. It parses
`application/actual-sync` protobuf bytes, reads messages after a timestamp,
inserts new messages with `INSERT OR IGNORE`, updates the Merkle tree, and
returns protobuf bytes with the same content type
([`packages/sync-server/src/app-sync.ts#L138-L201`](packages/sync-server/src/app-sync.ts#L138-L201)).
The client sends this binary request using `fetch`, and separately uploads and
downloads encrypted files over HTTP
([`packages/loot-core/src/server/post.ts#L213-L237`](packages/loot-core/src/server/post.ts#L213-L237),
[`packages/loot-core/src/server/cloud-storage.ts#L329-L375`](packages/loot-core/src/server/cloud-storage.ts#L329-L375),
[`packages/loot-core/src/server/cloud-storage.ts#L445-L474`](packages/loot-core/src/server/cloud-storage.ts#L445-L474)).
This means WebSockets are not a migration prerequisite for current sync
protocol compatibility.

The browser client itself is local-first: it stores its browser-side files and
preferences in IndexedDB, while browser SQLite is supplied by sql.js/WASM
([`packages/loot-core/src/platform/server/indexeddb/index.ts#L1-L29`](packages/loot-core/src/platform/server/indexeddb/index.ts#L1-L29),
[`packages/loot-core/src/platform/server/sqlite/index.ts#L1-L66`](packages/loot-core/src/platform/server/sqlite/index.ts#L1-L66)).
Cloudflare would host the web bundle and sync service; it would not replace that
client-local database.

### Authentication, administration, and integrations

Password authentication currently verifies Argon2id or bcrypt hashes and
creates or updates bearer-token sessions in SQLite
([`packages/sync-server/src/accounts/password.js#L1-L40`](packages/sync-server/src/accounts/password.js#L1-L40),
[`packages/sync-server/src/accounts/password.js#L70-L153`](packages/sync-server/src/accounts/password.js#L70-L153)).
The server also persists OpenID configuration and pending authorization state in
SQLite, and performs discovery/token/userinfo requests through
`openid-client` ([`packages/sync-server/src/accounts/openid.ts#L1-L24`](packages/sync-server/src/accounts/openid.ts#L1-L24),
[`packages/sync-server/src/accounts/openid.ts#L151-L175`](packages/sync-server/src/accounts/openid.ts#L151-L175),
[`packages/sync-server/src/accounts/openid.ts#L178-L236`](packages/sync-server/src/accounts/openid.ts#L178-L236)).

Admin and sharing operations are relational operations over users, files,
access grants, sessions, and ownership
([`packages/sync-server/src/app-admin.js#L36-L185`](packages/sync-server/src/app-admin.js#L36-L185),
[`packages/sync-server/src/app-admin.js#L187-L417`](packages/sync-server/src/app-admin.js#L187-L417)).
Integration credentials are currently stored in the account SQLite database;
the secret service uses names such as `gocardless_secretKey`,
`simplefin_token`, and provider-specific keys
([`packages/sync-server/src/services/secrets-service.js#L10-L25`](packages/sync-server/src/services/secrets-service.js#L10-L25),
[`packages/sync-server/src/services/secrets-service.js#L28-L75`](packages/sync-server/src/services/secrets-service.js#L28-L75)).

Bank synchronization calls external provider APIs. The implementations use
provider SDKs and/or `fetch`, and some workflows currently depend on process
memory and timers. Enable Banking keeps pending and completed authorization
maps in memory and waits for a client poll; the source explicitly says that
multi-instance deployments require sticky routing
([`packages/sync-server/src/app-enablebanking/app-enablebanking.ts#L85-L176`](packages/sync-server/src/app-enablebanking/app-enablebanking.ts#L85-L176),
[`packages/sync-server/src/app-enablebanking/app-enablebanking.ts#L385-L475`](packages/sync-server/src/app-enablebanking/app-enablebanking.ts#L385-L475)).
Akahu can wait through repeated 3-second refresh delays
([`packages/sync-server/src/app-akahu/app-akahu.ts#L268-L300`](packages/sync-server/src/app-akahu/app-akahu.ts#L268-L300)).

### Migrations and data shape

The current migration history creates the account database tables `auth`,
`sessions`, and `files`, then adds multi-user, access, ownership, expiration,
OpenID, and server-preference structures
([`packages/sync-server/migrations/1694360479680-create-account-db.js#L3-L21`](packages/sync-server/migrations/1694360479680-create-account-db.js#L3-L21),
[`packages/sync-server/migrations/1719409568000-multiuser.js#L5-L51`](packages/sync-server/migrations/1719409568000-multiuser.js#L5-L51),
[`packages/sync-server/migrations/1718889148000-openid.js#L3-L23`](packages/sync-server/migrations/1718889148000-openid.js#L3-L23)).
Migration state itself is stored in a local `.migrate` file under the configured
data directory ([`packages/sync-server/src/migrations.ts#L20-L49`](packages/sync-server/src/migrations.ts#L20-L49)).
An actual cutover therefore has to migrate at least one account SQLite file,
zero or more group SQLite files, and zero or more encrypted blob files while
preserving IDs and sync semantics.

## Cloudflare-Compatible Pieces

### Worker and static assets

Cloudflare Workers can serve APIs and static assets together, and the official
React/Vite guidance supports a React SPA plus a Worker API using the Cloudflare
Vite plugin ([Workers overview](https://developers.cloudflare.com/workers/),
[React + Vite](https://developers.cloudflare.com/workers/framework-guides/web-apps/react/),
[Static Assets](https://developers.cloudflare.com/workers/static-assets/)).
That maps well to the existing built web root and SPA fallback. The existing
COOP/COEP/CSP headers are application behavior that must be reproduced, not
assumed to be supplied by asset hosting
([`packages/sync-server/src/app.ts#L131-L155`](packages/sync-server/src/app.ts#L131-L155)).

The Worker binding model directly exposes D1, Durable Objects, Queues, and R2
through `env`; Cloudflare documents bindings as the preferred Worker access
path for these resources
([Bindings](https://developers.cloudflare.com/workers/runtime-apis/bindings/)).

### D1 for account metadata

D1 provides SQLite SQL semantics, Worker bindings, batched statements, and
transactional batch behavior ([D1 overview](https://developers.cloudflare.com/d1/),
[D1 Database API](https://developers.cloudflare.com/d1/worker-api/d1-database/)).
That is a good fit for users, auth methods, sessions, file metadata, sharing,
preferences, secret metadata, and import ledgers. The proposed Cloudflare
schema in the current worktree reflects this direction
([`packages/cloudflare-server/migrations/0001_initial.sql#L4-L101`](packages/cloudflare-server/migrations/0001_initial.sql#L4-L101)).

The fit has limits. Cloudflare documents a 2 MB maximum string/BLOB/table-row
size, a 100 KB SQL statement limit, a 100-parameter limit, and a 30-second
maximum query duration. Each individual D1 database is inherently single-
threaded and processes queries one at a time ([D1 limits](https://developers.cloudflare.com/d1/platform/limits/)).
The account metadata is likely to fit those limits, but bulk import and any
large message or snapshot payload must not be put in D1.

Cloudflare documents importing existing SQLite data into D1, but the import is
SQL-based rather than a direct runtime attachment of the existing database
file: raw SQLite files must first be converted to SQL, and transaction wrappers
must be removed. Imports are limited to 5 GiB per file
([D1 import and export](https://developers.cloudflare.com/d1/best-practices/import-export-data/)).
This helps with the account database, but does not automatically migrate
per-group SQLite files into Durable Object storage.

### Durable Objects with SQLite for sync groups

Durable Objects provide globally addressable, single-threaded instances with
strongly consistent storage and durable state. SQLite-backed objects support
SQL and have up to 10 GB per object on the documented paid-plan limits
([What are Durable Objects?](https://developers.cloudflare.com/durable-objects/concepts/what-are-durable-objects/),
[Durable Object limits](https://developers.cloudflare.com/durable-objects/platform/limits/)).
One object per sync group or budget is a natural replacement for one
`group-{groupId}.sqlite` file: it serializes the read-before-write sync
operation and keeps the message log and Merkle state together.

The mapping is not source-compatible. The Durable Object SQL API is synchronous
and its SQL `exec()` cannot execute `BEGIN TRANSACTION` or `SAVEPOINT`; callers
must use the Durable Object transaction APIs. Cloudflare also recommends
consuming SQL cursors synchronously before an `await`
([SQLite-backed Durable Object Storage](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/)).
The current sync implementation explicitly relies on a `better-sqlite3`
transaction and explicit SQL update sequence
([`packages/sync-server/src/sync-simple.js#L27-L56`](packages/sync-server/src/sync-simple.js#L27-L56)).
It needs a Worker-native repository and protocol handler, not just a changed
database filename.

The Durable Object SQL limits also cap each string/BLOB/table row at 2 MB and
each SQL statement at 100 KB. Current HTTP sync accepts a request body of up to
20 MB by default, so the port must define behavior for a message envelope or
message content that approaches the per-row limit
([`packages/sync-server/src/load-config.js#L170-L193`](packages/sync-server/src/load-config.js#L170-L193),
[Durable Object limits](https://developers.cloudflare.com/durable-objects/platform/limits/)).

### R2 for encrypted snapshots

R2 supports Worker-bound `put`, streaming `get`, metadata, checksums, conditional
operations, and strongly consistent writes and deletes
([R2 Workers API](https://developers.cloudflare.com/r2/api/workers/workers-api-reference/)).
Its documented object size and upload limits are much larger than Actual's
default 50 MB encrypted-file limit, so encrypted budget snapshots are a good
R2 workload ([R2 limits](https://developers.cloudflare.com/r2/platform/limits/)).

The migration must keep authorization in the Worker. Cloudflare's own R2
example warns that a bucket exposed through a Worker is publicly accessible
unless application authorization protects every operation
([R2 Worker usage and authorization](https://developers.cloudflare.com/r2/api/workers/workers-api-usage/)).
R2 can replace `file-{fileId}.blob`, while D1 stores the current object key,
checksum, encryption metadata, and lifecycle state. An immutable object key plus
a committed D1 pointer is a plausible replacement for the current overwrite
behavior, but the consistency protocol and orphan cleanup must be implemented.

### Queues, scheduled work, and alarms

Queues provide guaranteed delivery, retries, delays, batching, dead-letter
queues, and Worker integration ([Queues overview](https://developers.cloudflare.com/queues/)).
Cron Triggers can run maintenance or third-party API collection on a schedule
([Cron Triggers](https://developers.cloudflare.com/workers/configuration/cron-triggers/)),
and Durable Object alarms can wake a particular object later
([Durable Object SQLite storage and alarms](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/)).

These facilities fit session cleanup, orphan cleanup, provider refreshes, and
import jobs better than process timers. They do not replace the synchronous
request/response sync path. Queue messages are limited to 128 KB, with batches
limited to 100 messages or 256 KB total
([Queues limits](https://developers.cloudflare.com/queues/platform/limits/)),
so encrypted snapshots and potentially large sync payloads belong in R2 or the
direct HTTP/DO path, not in a Queue message.

### WebSockets

Workers and Durable Objects support standard WebSockets, and Durable Objects
provide a single coordination point for multiple connections. Hibernation lets
an object sleep while clients stay connected ([Workers WebSockets](https://developers.cloudflare.com/workers/runtime-apis/websockets/),
[Durable Object WebSockets](https://developers.cloudflare.com/durable-objects/best-practices/websockets/)).
This would be useful for a future push/realtime protocol, but the current
Actual sync server has no server WebSocket endpoint. The only WebSocket mention
in the server is the development Vite HMR proxy
([`packages/sync-server/src/app.ts#L131-L169`](packages/sync-server/src/app.ts#L131-L169)).

## Blockers

### 1. Durable local filesystem is a hard blocker for a direct Worker port

Workers' `node:fs` compatibility is a virtual filesystem: bundled files are
read-only and `/tmp` is writable but non-persistent and unique to a request.
The documented temporary-file size limit is 128 MB and temporary files count
against the Worker memory limit ([Workers `node:fs`](https://developers.cloudflare.com/workers/runtime-apis/nodejs/fs/)).
That cannot host the account SQLite file, group SQLite files, or uploaded blobs
across requests. Replacing `fs.writeFile`, `fs.unlink`, and filename-based
SQLite with bindings is mandatory.

### 2. Native Node dependencies do not become Worker-native by enabling Node compatibility

Workers provide a subset of Node APIs and also provide importable polyfill
stubs whose calls can throw; the compatibility documentation lists supported
and partial APIs rather than a general Node process environment
([Node.js compatibility](https://developers.cloudflare.com/workers/runtime-apis/nodejs/)).
Actual directly depends on native `better-sqlite3`, `argon2`, and `bcrypt`
([`packages/sync-server/package.json#L90-L110`](packages/sync-server/package.json#L90-L110)).
The current build also explicitly rebuilds those native modules for Electron
([`package.json#L51-L60`](package.json#L51-L60)).

The direct Worker path therefore needs a Worker-compatible database API and a
password strategy. Web Crypto fully supports digest, HMAC, PBKDF2, and key
derivation operations ([Workers Web Crypto](https://developers.cloudflare.com/workers/runtime-apis/web-crypto/)),
but that does not by itself verify existing Argon2id and bcrypt hashes. Legacy
hash verification needs a tested WASM or pure-JavaScript implementation, or a
controlled password migration/reset policy. Changing to PBKDF2 for new hashes
would not preserve existing hash compatibility on its own.

### 3. Express server lifecycle is the wrong entrypoint shape

Cloudflare Workers invoke an exported `fetch(request, env, ctx)` handler, while
the current server constructs Express middleware and calls `app.listen` or
`https.createServer` in `run()`
([`packages/sync-server/src/app.ts#L197-L233`](packages/sync-server/src/app.ts#L197-L233)).
Some application logic can be reused, but routing, request body parsing,
responses, error middleware, trusted-proxy handling, and all imports tied to
the Node process need an adapter or a rewrite.

### 4. Sync storage semantics must be preserved, not merely moved

Actual's sync behavior depends on timestamp deduplication, query-before-insert
responses, Merkle insertion and pruning, and reset/group-ID semantics
([`packages/sync-server/src/sync-simple.js#L27-L93`](packages/sync-server/src/sync-simple.js#L27-L93),
[`packages/sync-server/src/app-sync.ts#L149-L201`](packages/sync-server/src/app-sync.ts#L149-L201)).
Moving the message table to a DO is plausible, but every concurrent request,
reset, group generation, and response ordering case needs protocol tests against
the existing client fixtures. A naive D1-only implementation would also put
all groups behind one inherently single-threaded database.

### 5. Process-local provider state cannot survive Worker placement or hibernation

Enable Banking's callback/poll handoff is explicitly process-local and requires
sticky routing in a multi-instance Node deployment
([`packages/sync-server/src/app-enablebanking/app-enablebanking.ts#L159-L176`](packages/sync-server/src/app-enablebanking/app-enablebanking.ts#L159-L176)).
Workers and Durable Objects can coordinate this state, but it must be persisted
in D1/DO storage and redesigned around callbacks, alarms, Queues, or a durable
workflow. Similar care is needed for any SDK client cache, mutex, or timer.

### 6. Migration is a data transformation and cutover, not a deploy

D1's SQL import support helps with the account database but does not attach the
existing files to a Worker or convert group databases into DO-local SQLite.
Group databases need a custom importer that reads each legacy file, validates
message timestamps and Merkle state, and writes it to its destination object.
R2 needs a separate blob migration and an atomic metadata/reference strategy.
The existing migration state is itself a local file
([`packages/sync-server/src/migrations.ts#L34-L39`](packages/sync-server/src/migrations.ts#L34-L39)),
so the migration runner must also be replaced with D1/DO migrations and an
operator-verifiable cutover process.

### 7. Container hosting reduces runtime rewrite but not persistence risk

Cloudflare Containers can run existing container images and full Linux-like
applications, which makes the current Node/Docker image a plausible compute
starting point ([Cloudflare Containers](https://developers.cloudflare.com/containers/)).
However, Cloudflare documents that all Container disk is ephemeral: after sleep,
the next start has a fresh disk from the image. Cloudflare mentions an R2/FUSE
workaround but warns not to expect native SSD-like performance
([Container lifecycle and persistent disk](https://developers.cloudflare.com/containers/concepts/architecture/)).
That is unsafe as a drop-in home for SQLite databases and `/data` unless the
application is changed to externalize all durable state. Containers are also
documented as available on the Workers Paid plan
([Containers overview](https://developers.cloudflare.com/containers/)).

## Plausible Migration Options

### Option A: Cloudflare for static assets only

Build the existing `desktop-client` bundle and serve it as Workers Assets or
another Cloudflare static-hosting product, while the existing Node sync server
remains elsewhere. Preserve the existing API base URL and protocol.

- Effort: low.
- Benefit: immediate CDN/edge delivery with almost no server risk.
- Limitation: not Cloudflare-only; the sync server, database, filesystem, and
  native password modules remain external.

### Option B: Cloudflare Container as a transitional compute host

Put the current Docker image behind a Worker/Container route. This preserves
Node, Express, native modules, and most provider SDK behavior initially. Before
using it for real data, externalize account/group/blob durability to D1, DO, and
R2, or implement a carefully evaluated storage layer. Do not rely on the
Container's local `/data`, because its disk is ephemeral.

- Effort: medium for a stateless proof of concept; high for durable parity.
- Benefit: least initial application rewrite.
- Limitation: it does not solve persistence by itself and adds Container
  lifecycle, paid-plan, cold-start, and rollout considerations.

### Option C: Worker-native server with D1, DO SQLite, and R2

Implement a Worker `fetch` router that preserves `/account`, `/sync`, `/admin`,
`/secret`, provider, and `/openid` paths and wire it to:

- D1 for users, authentication methods, sessions, files, access grants,
  preferences, secret records, and migration/import ledgers.
- One SQLite-backed Durable Object per sync group or budget for message rows and
  Merkle state, using the DO transaction API and a serialized sync method.
- R2 for encrypted budget snapshots with immutable keys, checksums, metadata,
  and explicit authorization.
- Queues, Cron Triggers, DO alarms, or Workflows for cleanup, provider refresh,
  long imports, and callback coordination.
- Web Crypto plus a compatibility verifier for password migration.
- Workers Assets for the browser bundle.

This preserves the HTTP protocol and leaves the client-side local-first model
unchanged, but requires reimplementing the server persistence boundary and
testing exact behavior.

- Effort: high for core sync/auth/file parity; very high for full integration,
  import, operations, and rollback parity.
- Benefit: the cleanest genuinely Cloudflare-native architecture and the best
  scaling boundary, because sync groups can be independently coordinated by DOs.
- Limitation: D1 and DO SQLite are SQLite-like but not a drop-in
  `better-sqlite3` connection; password and SDK compatibility remain explicit
  work items.

### Option D: R2-backed SQLite files with Durable Object locking

Keep each group database as a serialized SQLite file in R2 and use a DO as the
per-group lock/owner. Each sync would download, mutate, and upload the file.
This could preserve more of the legacy database representation, but it creates
large read-modify-write operations, failure/orphan handling, and a custom
serialization protocol. It also forfeits the advantages of directly using
SQLite-backed DO storage.

- Effort: high.
- Benefit: potentially simpler one-time legacy-file import.
- Limitation: poorer latency and concurrency characteristics; not recommended
  for the steady-state sync path unless compatibility with the file format is a
  stronger requirement than performance.

## Effort Estimate

Qualitatively, this is a **large server-platform migration**, not a deployment
configuration change.

- **Small:** static web hosting and a Worker health/API shell. The current
  worktree already demonstrates a Worker build, bindings, security headers, and
  D1/R2/DO health checks
  ([`packages/cloudflare-server/src/index.ts#L7-L51`](packages/cloudflare-server/src/index.ts#L7-L51),
  [`packages/cloudflare-server/test/health.test.ts#L6-L20`](packages/cloudflare-server/test/health.test.ts#L6-L20)).
- **Moderate to large:** a Container proof of concept, because the current
  image is already containerized, but durable production behavior still needs a
  storage redesign.
- **Large:** Worker-native MVP covering password login, sessions, file metadata,
  encrypted snapshot upload/download, sharing, exact protobuf sync, group reset
  fencing, and a verified importer.
- **Very large:** full parity including OpenID, GoCardless, SimpleFIN, Pluggy,
  Akahu, Enable Banking, CORS proxy behavior, secret rotation, admin tooling,
  observability, backups, rollback, and web/desktop end-to-end coverage.

The current Cloudflare package should be assessed as an early scaffold, not as
partial production hosting. Its Worker returns `404` for every path except
`/health`, its Durable Object only returns `204`, and its D1 repository covers a
subset of metadata operations
([`packages/cloudflare-server/src/index.ts#L15-L36`](packages/cloudflare-server/src/index.ts#L15-L36),
[`packages/cloudflare-server/src/budget-sync.ts#L1-L5`](packages/cloudflare-server/src/budget-sync.ts#L1-L5),
[`packages/cloudflare-server/src/d1-repository.ts#L113-L480`](packages/cloudflare-server/src/d1-repository.ts#L113-L480)).
The project is therefore close to validating Cloudflare bindings, but far from
serving existing Actual clients or safely migrating existing data.

## Recommended Sequence

1. Keep the current Node server as the behavioral reference and add protocol
   fixtures that record sync, reset, sharing, file, and auth outcomes.
2. Prove the account schema and importer in D1 using a copy of a real account
   database, including foreign keys, legacy auth records, OpenID state, and
   session policy.
3. Implement one per-group Durable Object with exact message/Merkle behavior;
   compare responses and state digests against the Node implementation under
   concurrent requests.
4. Implement R2 snapshot lifecycle and authorization, including interrupted
   upload, reset, delete, and orphan cleanup cases.
5. Replace native password verification with a reviewed compatibility path and
   explicit hash-upgrade policy.
6. Port the remaining HTTP routes and external integrations one family at a
   time, moving all process-local state into durable bindings.
7. Run a rehearsal importer, verify row counts, blob checksums, message
   timestamp digests, and Merkle state, then cut over with a write freeze and a
   read-only rollback window.

## Primary Sources

### Repository

- [`packages/sync-server/src/app.ts`](packages/sync-server/src/app.ts)
- [`packages/sync-server/src/account-db.js`](packages/sync-server/src/account-db.js)
- [`packages/sync-server/src/db.js`](packages/sync-server/src/db.js)
- [`packages/sync-server/src/sync-simple.js`](packages/sync-server/src/sync-simple.js)
- [`packages/sync-server/src/app-sync.ts`](packages/sync-server/src/app-sync.ts)
- [`packages/sync-server/src/app-sync/services/files-service.ts`](packages/sync-server/src/app-sync/services/files-service.ts)
- [`packages/sync-server/src/accounts/password.js`](packages/sync-server/src/accounts/password.js)
- [`packages/sync-server/src/app-enablebanking/app-enablebanking.ts`](packages/sync-server/src/app-enablebanking/app-enablebanking.ts)
- [`packages/sync-server/package.json`](packages/sync-server/package.json)
- [`sync-server.Dockerfile`](sync-server.Dockerfile)
- [`packages/sync-server/docker-compose.yml`](packages/sync-server/docker-compose.yml)
- [`packages/cloudflare-server/src/index.ts`](packages/cloudflare-server/src/index.ts)
- [`packages/cloudflare-server/src/budget-sync.ts`](packages/cloudflare-server/src/budget-sync.ts)
- [`packages/cloudflare-server/src/d1-repository.ts`](packages/cloudflare-server/src/d1-repository.ts)
- [`packages/cloudflare-server/migrations/0001_initial.sql`](packages/cloudflare-server/migrations/0001_initial.sql)

### Official Cloudflare documentation

- [Workers](https://developers.cloudflare.com/workers/)
- [Workers limits](https://developers.cloudflare.com/workers/platform/limits/)
- [Node.js compatibility](https://developers.cloudflare.com/workers/runtime-apis/nodejs/)
- [Workers `node:fs`](https://developers.cloudflare.com/workers/runtime-apis/nodejs/fs/)
- [Workers Web Crypto](https://developers.cloudflare.com/workers/runtime-apis/web-crypto/)
- [Workers bindings](https://developers.cloudflare.com/workers/runtime-apis/bindings/)
- [Workers static assets](https://developers.cloudflare.com/workers/static-assets/)
- [React + Vite on Workers](https://developers.cloudflare.com/workers/framework-guides/web-apps/react/)
- [Durable Objects overview](https://developers.cloudflare.com/durable-objects/concepts/what-are-durable-objects/)
- [SQLite-backed Durable Object Storage](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/)
- [Durable Object limits](https://developers.cloudflare.com/durable-objects/platform/limits/)
- [Durable Object WebSockets](https://developers.cloudflare.com/durable-objects/best-practices/websockets/)
- [D1 overview](https://developers.cloudflare.com/d1/)
- [D1 Database API](https://developers.cloudflare.com/d1/worker-api/d1-database/)
- [D1 limits](https://developers.cloudflare.com/d1/platform/limits/)
- [D1 SQL statements and SQLite limitations](https://developers.cloudflare.com/d1/sql-api/sql-statements/)
- [D1 import and export](https://developers.cloudflare.com/d1/best-practices/import-export-data/)
- [R2 overview](https://developers.cloudflare.com/r2/)
- [R2 Workers API](https://developers.cloudflare.com/r2/api/workers/workers-api-reference/)
- [R2 limits](https://developers.cloudflare.com/r2/platform/limits/)
- [R2 Worker usage and authorization](https://developers.cloudflare.com/r2/api/workers/workers-api-usage/)
- [Queues](https://developers.cloudflare.com/queues/)
- [Queues limits](https://developers.cloudflare.com/queues/platform/limits/)
- [Cron Triggers](https://developers.cloudflare.com/workers/configuration/cron-triggers/)
- [Workers WebSockets](https://developers.cloudflare.com/workers/runtime-apis/websockets/)
- [Cloudflare Containers](https://developers.cloudflare.com/containers/)
- [Container lifecycle and persistent disk](https://developers.cloudflare.com/containers/concepts/architecture/)
