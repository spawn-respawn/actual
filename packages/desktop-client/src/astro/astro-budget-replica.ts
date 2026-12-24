import {
  listAccounts,
  readAccountProperties,
} from '@actual-app/cloudflare-server/account-queries';
import { ReplicaSnapshot } from '@actual-app/cloudflare-server/replica-format';
import type { SqliteClient } from '@effect/sql-sqlite-wasm';
import { Effect, Schema } from 'effect';

import { withBudgetDatabase } from './astro-opfs-budget';

const decodeSnapshot = Schema.decodeUnknownSync(ReplicaSnapshot);
const expiryMs = 5000;
let refreshAfter = 0;
let refreshing: Promise<void> | undefined;

export function invalidateBudgetReplica() {
  refreshAfter = 0;
}

function readRevision(sql: SqliteClient.SqliteClient) {
  return Effect.gen(function* () {
    yield* sql`CREATE TABLE IF NOT EXISTS replica_metadata (revision INTEGER NOT NULL)`;
    const [row] = yield* sql<{
      revision: number;
    }>`SELECT revision FROM replica_metadata`;
    return row?.revision;
  });
}

function affinity(type: string) {
  const upper = type.toUpperCase();
  if (upper.includes('INT')) return 'INTEGER';
  if (/CHAR|CLOB|TEXT/.test(upper)) return 'TEXT';
  if (/REAL|FLOA|DOUB/.test(upper)) return 'REAL';
  if (upper === '' || upper.includes('BLOB')) return 'BLOB';
  return 'NUMERIC';
}

function installSnapshot(
  sql: SqliteClient.SqliteClient,
  snapshot: typeof ReplicaSnapshot.Type,
) {
  return sql.withTransaction(
    Effect.gen(function* () {
      for (const table of snapshot.tables) {
        const name = `"${table.name}"`;
        // Names are validated by ReplicaSnapshot. Never execute D1 schema SQL.
        const definitions = table.columns.map(
          column => `"${column.name}" ${affinity(column.type)}`,
        );
        const values = table.columns.map(
          column => `json_extract(value, '$.${column.name}')`,
        );
        yield* sql.unsafe(`DROP TABLE IF EXISTS ${name}`);
        yield* sql.unsafe(`CREATE TABLE ${name} (${definitions.join(', ')})`);
        for (let offset = 0; offset < table.rows.length; offset += 500) {
          yield* sql.unsafe(
            `INSERT INTO ${name} SELECT ${values.join(', ')} FROM json_each(?)`,
            [JSON.stringify(table.rows.slice(offset, offset + 500))],
          );
        }
      }
      yield* sql`CREATE INDEX replica_transaction_id ON budget_transactions (id)`;
      yield* sql`CREATE INDEX replica_transaction_account ON budget_transactions (account_id, date)`;
      yield* sql`CREATE INDEX replica_account_id ON budget_accounts (id)`;
      yield* sql`CREATE INDEX replica_category_id ON budget_categories (id)`;
      yield* sql`CREATE INDEX replica_payee_id ON budget_payees (id)`;
      yield* sql`CREATE INDEX replica_record_key ON budget_records (table_name, record_key)`;
      yield* sql`DELETE FROM replica_metadata`;
      yield* sql`INSERT INTO replica_metadata VALUES (${snapshot.revision})`;
    }),
  );
}

async function refresh() {
  if (refreshing) return refreshing;
  if (Date.now() < refreshAfter) return;
  const started = Date.now();
  refreshing = withBudgetDatabase(sql =>
    Effect.gen(function* () {
      const revision = yield* readRevision(sql);
      const params = revision === undefined ? '' : `?since=${revision}`;
      const response = yield* Effect.promise(signal =>
        fetch(`/api/budget/replica${params}`, {
          signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
        }).catch(() => null),
      );
      if (!response || response.status >= 500) {
        if (revision !== undefined) return;
        return yield* Effect.fail(
          new Error('Budget replica has not been downloaded'),
        );
      }
      if (response.status === 204 && revision !== undefined) return;
      if (!response.ok) {
        return yield* Effect.fail(new Error('Budget replica unavailable'));
      }
      const snapshot = yield* Effect.tryPromise(async () =>
        decodeSnapshot(await response.json()),
      );
      yield* installSnapshot(sql, snapshot);
    }),
  );
  try {
    await refreshing;
    refreshAfter = started + expiryMs;
  } finally {
    refreshing = undefined;
  }
}

export function listReplicaAccounts() {
  return readReplica(listAccounts);
}

export function readReplicaAccountProperties(accountId: string) {
  return readReplica(read => readAccountProperties(read, accountId));
}

async function readReplica<Result>(
  query: (read: Parameters<typeof listAccounts>[0]) => Promise<Result>,
) {
  await refresh();
  return withBudgetDatabase(sql =>
    Effect.gen(function* () {
      yield* sql`PRAGMA query_only = ON`;
      return yield* Effect.tryPromise({
        try: signal =>
          query((statement, parameters) =>
            Effect.runPromise(sql.unsafe(statement, parameters), { signal }),
          ),
        catch: error => error,
      });
    }),
  );
}
