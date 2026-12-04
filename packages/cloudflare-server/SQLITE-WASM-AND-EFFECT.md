# SQLite WASM and Effect for the Cloudflare app

Keep D1 authoritative for synced data and React for the interactive screens. The local-first target is a browser SQLite replica that reads locally and commits offline edits to a durable outbox before replaying them against D1. The Cash Flow report worker is a separate, read-only pilot; it is not the replica.

## What to borrow from Actual

- [#9269](https://github.com/actualbudget/actual/pull/9269) adds official `@sqlite.org/sqlite-wasm` behind a small database interface and tests statement cleanup and export/import. Borrow the interface and worker packaging, not the legacy storage facade.
- [#9270](https://github.com/actualbudget/actual/pull/9270) adds OPFS worker storage, Web Locks to prevent two writers, and an IndexedDB fallback. A disposable report snapshot can fall back to D1 instead of implementing another persistent store.
- [#9271](https://github.com/actualbudget/actual/pull/9271) shows how Actual gates rollout and tests persistence and tab handover. [#9573](https://github.com/actualbudget/actual/pull/9573) verifies the copied file byte-for-byte before deleting the original. For our cache, validate a replacement before publishing it; never delete or modify the D1 source.

## Local-first rollout

1. Start with budget notes. The authenticated `/api/budget/sync-note` endpoint returns a note and the budget revision together. A replay includes the base revision and a client-generated operation ID. D1 commits the note, revision, and replay receipt in one atomic batch. A stale revision returns the current note without overwriting it; a repeated operation ID acknowledges only the original payload. The existing online notes flow still uses its original endpoint.
2. Try `/d1/budget?localFirstNotes=1` on a trusted browser after applying `0014_budget_sync_receipts.sql`. Open notes online first. Notes can then be edited when the note API is unreachable. Effect SQLite WASM stores the draft and pending operation together in OPFS, and Web Locks serialize access across tabs. The outbox retries on save, app launch, and reconnect. Conflicts leave the draft on disk and do not overwrite D1. There is no conflict resolution screen yet. This pilot does not make the Astro shell or the rest of the budget available offline, and notes persist on this browser even after sign-out.
3. Try `/d1/budget?localFirstBudget=1` to enable the notes pilot and the shared budget replica. On the first account read, the browser downloads a revisioned D1 snapshot of accounts, categories, payees, transactions, and auxiliary budget records. Effect SQLite installs it atomically in OPFS. The account list and account balance/count reads run the same fixed SQL on D1 and the replica, using the last installed snapshot when the data API is unreachable. Register and report reads use typed D1 operations and still require the hosted API. The hosted app and replica do not load the ActualQL compiler. This opt-in stores financial data on the browser after sign-out. Use a trusted browser; clearing site data removes the copy and any pending edits.
4. Full local-first parity still requires offline startup and moving writes and derived budget calculations to the local database. Transactions, transfers, allocations, schedules, and undo still use the existing hosted write path. Preserve Actual’s existing behavior for those operations and verify their atomicity and sync semantics before switching them over.

## Read-only report pilot

1. Try `/d1/reports/cash-flow?cashFlowSqlite=1` in a local Astro preview. Monthly views load Effect’s SQLite WASM adapter in a dedicated worker and aggregate daily D1 totals in memory. No transaction details or browser files are stored; if the worker fails, the existing D1 report is used.
2. Run the same report in a lazy-loaded worker on a synthetic, revision-tagged snapshot. Start in memory; measure cold load, repeat queries and memory against D1 before opting into OPFS. Compare results for transfers, splits, tombstones and date boundaries with D1 and Actual.
3. Add OPFS only if persistence pays off. Require opt-in, separate files by budget and schema version, invalidate outdated snapshots using the server revision, and provide a clear local-data action for shared devices. Keep offline edits, mutation queues and conflict handling out of this slice.

The report worker uses `@effect/sql-sqlite-wasm` with `@effect/wa-sqlite` as its only SQLite engine. The Effect 3 `@effect/sql-d1` client handles hosted snapshot, revision, transaction list, health, and Cash Flow row queries. It does not expose D1 batches or per-statement change counts, so paths that rely on these use the native binding to preserve atomicity and revision semantics.

Replace the legacy message bridge one workflow at a time once its typed HTTP interface is exercised in production. Monorepo consolidation and global state replacement are outside this migration.
