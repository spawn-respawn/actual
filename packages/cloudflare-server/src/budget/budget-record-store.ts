import { additionalBudgetTables } from '#server/budget/budget-schema';
import type { AdditionalBudgetTable } from '#server/budget/budget-schema';

export type BudgetRecordTable = AdditionalBudgetTable;
export type BudgetRecordValue = Record<string, unknown>;

export type BudgetRecordEntry<T extends BudgetRecordValue = BudgetRecordValue> =
  {
    id: string;
    value: T;
  };

export type AllBudgetRecordEntry<
  T extends BudgetRecordValue = BudgetRecordValue,
> = BudgetRecordEntry<T> & { table: BudgetRecordTable };

export type RevisionMode = 'none' | 'always' | 'if-changed';
export type RevisionWriteMode = Exclude<RevisionMode, 'none'>;

export type ListRecordsOptions = {
  includeTombstoned?: boolean;
  orderBy?: string;
  descending?: boolean;
  onInvalid?: 'throw' | 'skip';
};

const knownTables = new Set<string>(additionalBudgetTables);
const fieldName = /^[a-z][a-z0-9_]*$/;

function pathFor(field: string): string {
  if (!fieldName.test(field)) {
    throw new Error(`Invalid budget record field: ${field}`);
  }
  return `$.${field}`;
}

function ensureTable(table: BudgetRecordTable): void {
  if (!knownTables.has(table)) {
    throw new Error(`Unknown budget record table: ${table}`);
  }
}

function parseRecord<T extends BudgetRecordValue>(rowJson: string): T {
  const parsed: unknown = JSON.parse(rowJson);
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Budget record is not a JSON object');
  }
  return parsed as T;
}

export function createBudgetRecordStore(database: D1Database) {
  async function read<T extends BudgetRecordValue = BudgetRecordValue>(
    table: BudgetRecordTable,
    id: string,
    options: { includeTombstoned?: boolean } = {},
  ): Promise<BudgetRecordEntry<T> | null> {
    ensureTable(table);
    const sql = `SELECT row_json FROM budget_records
      WHERE table_name = ? AND record_key = ?${
        options.includeTombstoned
          ? ''
          : " AND COALESCE(json_extract(row_json, '$.tombstone'), 0) = 0"
      }`;
    const row = await database
      .prepare(sql)
      .bind(table, id)
      .first<{ row_json: string }>();
    return row === null ? null : { id, value: parseRecord<T>(row.row_json) };
  }

  async function list<T extends BudgetRecordValue = BudgetRecordValue>(
    table: BudgetRecordTable,
    options: ListRecordsOptions = {},
  ): Promise<Array<BudgetRecordEntry<T>>> {
    ensureTable(table);
    const conditions = ['table_name = ?'];
    const bindings: string[] = [table];
    if (!options.includeTombstoned) {
      conditions.push("COALESCE(json_extract(row_json, '$.tombstone'), 0) = 0");
    }
    let sql = `SELECT record_key, row_json FROM budget_records
      WHERE ${conditions.join(' AND ')}`;
    if (options.orderBy === undefined) {
      sql += ' ORDER BY record_key';
    } else {
      const path = pathFor(options.orderBy);
      sql += ` ORDER BY json_extract(row_json, '${path}')${
        options.descending ? ' DESC' : ''
      }, record_key`;
    }
    const { results } = await database
      .prepare(sql)
      .bind(...bindings)
      .all<{ record_key: string; row_json: string }>();
    const entries: Array<BudgetRecordEntry<T>> = [];
    for (const row of results) {
      try {
        entries.push({
          id: row.record_key,
          value: parseRecord<T>(row.row_json),
        });
      } catch (error) {
        if (options.onInvalid !== 'skip') throw error;
      }
    }
    return entries;
  }

  async function readAll<
    T extends BudgetRecordValue = BudgetRecordValue,
  >(): Promise<Array<AllBudgetRecordEntry<T>>> {
    const { results } = await database
      .prepare(
        `SELECT table_name, record_key, row_json FROM budget_records
         ORDER BY table_name, record_key`,
      )
      .all<{ table_name: string; record_key: string; row_json: string }>();
    return results.map(row => ({
      table: row.table_name as BudgetRecordTable,
      id: row.record_key,
      value: parseRecord<T>(row.row_json),
    }));
  }

  async function getRevision(): Promise<number> {
    const row = await database
      .prepare(
        "SELECT revision FROM budget_revisions WHERE id = 'hosted-budget'",
      )
      .first<{ revision: number }>();
    return row?.revision ?? 0;
  }

  async function count(table: BudgetRecordTable): Promise<number> {
    ensureTable(table);
    const row = await database
      .prepare(
        'SELECT COUNT(*) AS count FROM budget_records WHERE table_name = ?',
      )
      .bind(table)
      .first<{ count: number }>();
    return row?.count ?? 0;
  }

  async function countByTable(): Promise<Record<string, number>> {
    const { results } = await database
      .prepare(
        'SELECT table_name, COUNT(*) AS count FROM budget_records GROUP BY table_name',
      )
      .all<{ table_name: string; count: number }>();
    return Object.fromEntries(results.map(row => [row.table_name, row.count]));
  }

  function putStatement(
    table: BudgetRecordTable,
    id: string,
    row: BudgetRecordValue,
    options: { ifChanged?: boolean } = {},
  ): D1PreparedStatement {
    ensureTable(table);
    const statement = options.ifChanged
      ? database.prepare(
          `INSERT INTO budget_records (table_name, record_key, row_json)
           VALUES (?, ?, ?)
           ON CONFLICT (table_name, record_key) DO UPDATE SET row_json = excluded.row_json
           WHERE budget_records.row_json != excluded.row_json`,
        )
      : database.prepare(
          `INSERT INTO budget_records (table_name, record_key, row_json)
           VALUES (?, ?, ?)
           ON CONFLICT (table_name, record_key) DO UPDATE SET row_json = excluded.row_json`,
        );
    return statement.bind(table, id, JSON.stringify(row));
  }

  function patchStatement(
    table: BudgetRecordTable,
    id: string,
    fields: BudgetRecordValue,
    options: { create?: BudgetRecordValue } = {},
  ): D1PreparedStatement {
    ensureTable(table);
    for (const field of Object.keys(fields)) {
      pathFor(field);
    }
    if (Object.keys(fields).length === 0) {
      throw new Error('Budget record patch requires at least one field');
    }
    const patch = JSON.stringify(fields);
    if (options.create) {
      const initial = { ...options.create, ...fields };
      return database
        .prepare(
          `INSERT INTO budget_records (table_name, record_key, row_json)
           VALUES (?, ?, ?)
           ON CONFLICT (table_name, record_key) DO UPDATE SET
             row_json = json_patch(budget_records.row_json, ?)`,
        )
        .bind(table, id, JSON.stringify(initial), patch);
    }
    return database
      .prepare(
        `UPDATE budget_records SET row_json = json_patch(row_json, ?)
         WHERE table_name = ? AND record_key = ?`,
      )
      .bind(patch, table, id);
  }

  function tombstoneStatement(
    table: BudgetRecordTable,
    id: string,
  ): D1PreparedStatement {
    ensureTable(table);
    return database
      .prepare(
        `UPDATE budget_records SET row_json = json_set(row_json, '$.tombstone', 1)
         WHERE table_name = ? AND record_key = ?
           AND COALESCE(json_extract(row_json, '$.tombstone'), 0) = 0`,
      )
      .bind(table, id);
  }

  function tombstoneWhereStatement(
    table: BudgetRecordTable,
    field: string,
    value: unknown,
  ): D1PreparedStatement {
    ensureTable(table);
    const path = pathFor(field);
    return database
      .prepare(
        `UPDATE budget_records SET row_json = json_set(row_json, '$.tombstone', 1)
         WHERE table_name = ? AND json_extract(row_json, ?) = ?
           AND COALESCE(json_extract(row_json, '$.tombstone'), 0) = 0`,
      )
      .bind(table, path, value);
  }

  function removeStatement(
    table: BudgetRecordTable,
    id: string,
  ): D1PreparedStatement {
    ensureTable(table);
    return database
      .prepare(
        'DELETE FROM budget_records WHERE table_name = ? AND record_key = ?',
      )
      .bind(table, id);
  }

  function deleteAllStatement(): D1PreparedStatement {
    return database.prepare('DELETE FROM budget_records');
  }

  function deleteTableStatement(table: BudgetRecordTable): D1PreparedStatement {
    ensureTable(table);
    return database
      .prepare('DELETE FROM budget_records WHERE table_name = ?')
      .bind(table);
  }

  function copyFromStagingStatement(
    importId: string,
    table?: BudgetRecordTable,
  ): D1PreparedStatement {
    if (table !== undefined) ensureTable(table);
    if (table === undefined) {
      return database
        .prepare(
          `INSERT OR REPLACE INTO budget_records (table_name, record_key, row_json)
           SELECT table_name, record_key, row_json
           FROM budget_import_records
           WHERE import_id = ?`,
        )
        .bind(importId);
    }
    return database
      .prepare(
        `INSERT OR REPLACE INTO budget_records (table_name, record_key, row_json)
         SELECT table_name, record_key, row_json
         FROM budget_import_records
         WHERE import_id = ? AND table_name = ?`,
      )
      .bind(importId, table);
  }

  function revisionStatement(
    mode: RevisionWriteMode = 'always',
  ): D1PreparedStatement {
    return mode === 'if-changed'
      ? database.prepare(
          `UPDATE budget_revisions SET revision = revision + 1
           WHERE id = 'hosted-budget' AND changes() > 0`,
        )
      : database.prepare(
          `UPDATE budget_revisions SET revision = revision + 1
           WHERE id = 'hosted-budget'`,
        );
  }

  async function commit(
    statements: readonly D1PreparedStatement[],
    options: { revision?: RevisionMode } = {},
  ): Promise<D1Result[]> {
    const mode = options.revision ?? 'always';
    const batch =
      mode === 'none'
        ? [...statements]
        : [...statements, revisionStatement(mode)];
    if (batch.length === 0) return [];
    return database.batch(batch);
  }

  async function write(
    table: BudgetRecordTable,
    id: string,
    row: BudgetRecordValue,
    options: { ifChanged?: boolean; revision?: RevisionMode } = {},
  ): Promise<boolean> {
    const result = await commit(
      [putStatement(table, id, row, { ifChanged: options.ifChanged })],
      { revision: options.revision ?? 'always' },
    );
    return (result[0]?.meta.changes ?? 0) > 0;
  }

  async function patch(
    table: BudgetRecordTable,
    id: string,
    fields: BudgetRecordValue,
    options: {
      create?: BudgetRecordValue;
      revision?: RevisionMode;
    } = {},
  ): Promise<boolean> {
    const result = await commit(
      [patchStatement(table, id, fields, { create: options.create })],
      { revision: options.revision ?? 'always' },
    );
    return (result[0]?.meta.changes ?? 0) > 0;
  }

  async function tombstone(
    table: BudgetRecordTable,
    id: string,
    options: { revision?: RevisionMode } = {},
  ): Promise<boolean> {
    const result = await commit([tombstoneStatement(table, id)], {
      revision: options.revision ?? 'if-changed',
    });
    return (result[0]?.meta.changes ?? 0) > 0;
  }

  async function remove(
    table: BudgetRecordTable,
    id: string,
    options: { revision?: RevisionMode } = {},
  ): Promise<boolean> {
    const result = await commit([removeStatement(table, id)], {
      revision: options.revision ?? 'if-changed',
    });
    return (result[0]?.meta.changes ?? 0) > 0;
  }

  return {
    read,
    list,
    readAll,
    getRevision,
    count,
    countByTable,
    write,
    patch,
    tombstone,
    remove,
    commit,
    statements: {
      put: putStatement,
      patch: patchStatement,
      tombstone: tombstoneStatement,
      tombstoneWhere: tombstoneWhereStatement,
      remove: removeStatement,
      deleteAll: deleteAllStatement,
      deleteTable: deleteTableStatement,
      copyFromStaging: copyFromStagingStatement,
      revision: revisionStatement,
    },
  };
}

export type BudgetRecordStore = ReturnType<typeof createBudgetRecordStore>;
