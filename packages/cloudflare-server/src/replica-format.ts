import { Schema } from 'effect';

export const replicaTables = [
  'budget_accounts',
  'budget_category_groups',
  'budget_categories',
  'budget_payees',
  'budget_transactions',
  'budget_records',
] as const;

export const replicaRowLimit = 100_000;
export const replicaByteLimit = 24 * 1024 * 1024;

const Column = Schema.Struct({
  name: Schema.String.pipe(Schema.pattern(/^[a-z][a-z0-9_]*$/)),
  type: Schema.String,
});
const Table = Schema.Struct({
  name: Schema.Literal(...replicaTables),
  columns: Schema.Array(Column).pipe(Schema.minItems(1)),
  rows: Schema.Array(
    Schema.Record({
      key: Schema.String.pipe(Schema.pattern(/^[a-z][a-z0-9_]*$/)),
      value: Schema.Union(Schema.Null, Schema.String, Schema.Finite),
    }),
  ).pipe(Schema.maxItems(replicaRowLimit)),
});
export const ReplicaSnapshot = Schema.Struct({
  version: Schema.Literal(1),
  revision: Schema.NonNegativeInt,
  tables: Schema.Array(Table).pipe(
    Schema.itemsCount(replicaTables.length),
    Schema.filter(
      tables =>
        new Set(tables.map(table => table.name)).size === replicaTables.length,
    ),
  ),
});
