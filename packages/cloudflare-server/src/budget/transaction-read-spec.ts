import { Schema } from 'effect';

export const transactionFields = [
  'id',
  'date',
  'month',
  'year',
  'amount',
  'absAmount',
  'wholeAmount',
  'negatedAmount',
  'account',
  'account.name',
  'account.offbudget',
  'account.closed',
  'payee',
  'payee.name',
  'payee.transfer_acct',
  'payee.transfer_acct.name',
  'payee.transfer_acct.offbudget',
  'category',
  'category.name',
  'category.hidden',
  'category.is_income',
  'category.group',
  'category.group.name',
  'category.group.hidden',
  'notes',
  'imported_payee',
  'imported_id',
  'error',
  'raw_synced_data',
  'schedule',
  'transfer_id',
  'parent_id',
  'is_parent',
  'is_child',
  'starting_balance_flag',
  'cleared',
  'reconciled',
  'tombstone',
  'sort_order',
] as const;
const Field = Schema.Literal(...transactionFields);
export type TransactionField = typeof Field.Type;

const Scalar = Schema.Union(
  Schema.Null,
  Schema.Boolean,
  Schema.Finite,
  Schema.String.pipe(Schema.maxLength(10000)),
);
const Comparison = Schema.Struct({
  kind: Schema.Literal('comparison'),
  field: Field,
  op: Schema.Literal(
    'eq',
    'ne',
    'gt',
    'gte',
    'lt',
    'lte',
    'like',
    'notLike',
    'regex',
    'in',
    'notIn',
  ),
  value: Schema.Union(
    Scalar,
    Schema.Array(Scalar).pipe(Schema.maxItems(50000)),
  ),
  ignoreCase: Schema.optional(Schema.Boolean),
});
export type TransactionPredicate =
  | typeof Comparison.Type
  | {
      readonly kind: 'all' | 'any';
      readonly items: readonly TransactionPredicate[];
    };
const Predicate: Schema.Schema<TransactionPredicate> = Schema.suspend(() =>
  Schema.Union(
    Comparison,
    Schema.Struct({
      kind: Schema.Literal('all', 'any'),
      items: Schema.Array(Predicate).pipe(Schema.maxItems(200)),
    }),
  ),
);
const Common = {
  where: Predicate,
  visibility: Schema.Literal('live', 'includingDeleted'),
  splits: Schema.Literal('roots', 'leaves', 'individual', 'families'),
};
const page = {
  limit: Schema.NullOr(Schema.Int.pipe(Schema.between(0, 50000))),
  offset: Schema.Int.pipe(Schema.between(0, 1000000)),
};
export const TransactionReadSpec = Schema.Union(
  Schema.Struct({
    ...Common,
    ...page,
    operation: Schema.Literal('register'),
    fields: Schema.NullOr(
      Schema.Array(Field).pipe(Schema.minItems(1), Schema.maxItems(40)),
    ),
    order: Schema.Array(
      Schema.Struct({ field: Field, direction: Schema.Literal('asc', 'desc') }),
    ).pipe(Schema.maxItems(12)),
  }),
  Schema.Struct({
    ...Common,
    ...page,
    operation: Schema.Literal('totals'),
    dimensions: Schema.Array(Field).pipe(Schema.maxItems(12)),
    fields: Schema.Array(Field).pipe(Schema.maxItems(20)),
    aggregates: Schema.optional(
      Schema.Array(
        Schema.Struct({
          op: Schema.Literal('sum', 'avg', 'min', 'max', 'count'),
          field: Schema.Union(Field, Schema.Literal('*')),
        }),
      ).pipe(Schema.maxItems(8)),
    ),
  }),
);
export type TransactionReadSpec = typeof TransactionReadSpec.Type;
export type TransactionReadRow = Record<string, unknown>;

export function isTransactionField(value: string): value is TransactionField {
  return Schema.is(Field)(value);
}
