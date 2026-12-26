import { additionalBudgetTables } from '@actual-app/cloudflare-server/budget-schema';
import {
  exceedsSafeUnzipLimits,
  safeZip,
} from '@actual-app/core/server/util/zip';
import { SqliteClient } from '@effect/sql-sqlite-wasm';
import { Effect } from 'effect';
import schema from 'virtual:actual-export-schema?raw';

type Row = Record<string, unknown>;
type Snapshot = {
  accounts: Row[];
  categoryGroups: Row[];
  categories: Row[];
  payees: Row[];
  transactions: Row[];
  tables: Record<string, Row[]>;
};

self.onmessage = async ({ data: budgetName }: MessageEvent<string>) => {
  try {
    const response = await fetch('/api/budget/snapshot', { cache: 'no-store' });
    if (!response.ok) throw new Error('Could not load snapshot');
    const zip = await Effect.runPromise(
      exportBudget(await response.json(), budgetName).pipe(
        Effect.provide(SqliteClient.layerMemory({})),
      ),
    );
    self.postMessage(zip, { transfer: [zip.buffer] });
  } catch {
    self.postMessage(null);
  }
};

// Core entities use the hosted API's camelCase names. Auxiliary tables already
// contain native SQLite rows, including mixed-case mapping columns.
function nativeRow(row: Row, aliases: Record<string, string> = {}) {
  return Object.fromEntries(
    Object.entries(row).map(([key, value]) => [
      aliases[key] ??
        key.replace(/[A-Z]/g, letter => '_' + letter.toLowerCase()),
      value,
    ]),
  );
}

function nativeTables(snapshot: Snapshot): Record<string, Row[]> {
  const tables: Record<string, Row[]> = {
    accounts: snapshot.accounts.map(row => nativeRow(row)),
    category_groups: snapshot.categoryGroups.map(row => nativeRow(row)),
    categories: snapshot.categories.map(row =>
      nativeRow(row, { categoryGroupId: 'cat_group' }),
    ),
    payees: snapshot.payees.map(row =>
      nativeRow(row, { transferAccountId: 'transfer_acct' }),
    ),
  };
  for (const [table, rows] of Object.entries(snapshot.tables)) {
    if (!additionalBudgetTables.some(name => name === table)) {
      throw new Error('Unknown budget table');
    }
    tables[table] = rows;
  }
  return tables;
}

function sqliteValue(value: unknown) {
  if (typeof value === 'boolean') return Number(value);
  if (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'number'
  ) {
    return value;
  }
  throw new Error('Invalid SQLite value');
}

function sqliteRow(row: Row) {
  return Object.fromEntries(
    Object.entries(row).map(([key, value]) => [key, sqliteValue(value)]),
  );
}

function exportBudget(snapshot: Snapshot, budgetName: string) {
  return Effect.gen(function* () {
    if (!Array.isArray(snapshot.transactions)) {
      throw new Error('Invalid transaction snapshot');
    }
    const tables = nativeTables(snapshot);
    const sql = yield* SqliteClient.SqliteClient;
    yield* sql.unsafe(schema);
    yield* sql`BEGIN`;
    for (const [table, rows] of Object.entries(tables)) {
      if (!Array.isArray(rows)) throw new Error('Invalid budget rows');
      for (const row of rows) {
        yield* sql`INSERT INTO ${sql(table)} ${sql.insert(sqliteRow(row))}`;
      }
    }
    // Avoid keeping a second copy of the largest table in memory.
    for (let i = 0; i < snapshot.transactions.length; i += 32) {
      const batch = snapshot.transactions
        .slice(i, i + 32)
        .map(({ payeeId, description, ...row }) => {
          const transaction = nativeRow(row, {
            accountId: 'acct',
            categoryId: 'category',
            isParent: 'isParent',
            isChild: 'isChild',
          });
          // Actual joins transactions.description to payee_mapping, not a name.
          transaction.description = payeeId ?? description;
          return sqliteRow(transaction);
        });
      yield* sql`INSERT INTO transactions ${sql.insert(batch)}`;
    }
    // Both standard budget modes require an income group, even for a new ledger.
    yield* sql`INSERT INTO category_groups (id, name, is_income, sort_order, tombstone, hidden)
      SELECT ${crypto.randomUUID()}, 'Income', 1, 0, 0, 0
      WHERE NOT EXISTS (SELECT 1 FROM category_groups WHERE is_income = 1 AND tombstone = 0)`;
    // Hosted entities created after import may not have identity mappings.
    yield* sql`INSERT OR IGNORE INTO payee_mapping (id, targetId) SELECT id, id FROM payees`;
    yield* sql`INSERT OR IGNORE INTO category_mapping (id, transferId) SELECT id, id FROM categories`;
    yield* sql`COMMIT`;
    const checks = yield* sql<{
      integrity_check: string;
    }>`PRAGMA integrity_check`;
    if (checks.length !== 1 || checks[0].integrity_check !== 'ok') {
      throw new Error('Invalid database');
    }
    const entries = {
      'db.sqlite': yield* sql.export,
      'metadata.json': new TextEncoder().encode(
        JSON.stringify({ id: crypto.randomUUID(), budgetName }),
      ),
    };
    const archive = safeZip(entries);
    if (exceedsSafeUnzipLimits(archive, entries)) {
      throw new Error('Archive exceeds import limits');
    }
    return archive;
  });
}
