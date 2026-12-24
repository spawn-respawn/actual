import { isTransactionField } from '@actual-app/cloudflare-server/transaction-read-spec';
import type {
  TransactionField,
  TransactionPredicate,
  TransactionReadRow,
  TransactionReadSpec,
} from '@actual-app/cloudflare-server/transaction-read-spec';

import { reuseAstroBudgetRead } from './astro-budget-cache';

const comparisonOperators = {
  $is: 'eq',
  $eq: 'eq',
  $isNot: 'ne',
  $ne: 'ne',
  $gt: 'gt',
  $gte: 'gte',
  $lt: 'lt',
  $lte: 'lte',
  $like: 'like',
  $notlike: 'notLike',
  $regexp: 'regex',
  $oneof: 'in',
  $in: 'in',
  $notin: 'notIn',
} as const;

type Comparison = Extract<TransactionPredicate, { kind: 'comparison' }>;
type Scalar = string | number | boolean | null;

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function fieldOf(field: string): TransactionField {
  const name = field.replace(/^\$/, '').replace(/\.id$/, '');
  if (!isTransactionField(name)) {
    throw new Error(`Unsupported transaction field: ${name}`);
  }
  return name;
}

function readField(expression: unknown): TransactionField {
  if (typeof expression === 'string') return fieldOf(expression);
  if (record(expression)) {
    if (typeof expression.$id === 'string') return fieldOf(expression.$id);
    if (expression.$day === '$date') return 'date';
    if (expression.$month === '$date') return 'month';
    if (expression.$year === '$date') return 'year';
  }
  throw new Error('Unsupported transaction dimension');
}

function filterFields(
  field: TransactionField,
  transform: unknown,
): TransactionField {
  if (!transform || transform === '$lower' || transform === '$day') {
    return field;
  }
  if (field === 'date') {
    if (transform === '$month') return 'month';
    if (transform === '$year') return 'year';
  }
  if (field === 'amount') {
    if (transform === '$neg') return 'negatedAmount';
    if (transform === '$abs') return 'absAmount';
    if (
      record(transform) &&
      record(transform.$abs) &&
      Array.isArray(transform.$abs.$idiv) &&
      transform.$abs.$idiv[0] === '$' &&
      transform.$abs.$idiv[1] === 100
    ) {
      return 'wholeAmount';
    }
  }
  throw new Error('Unsupported transaction filter transform');
}

function isScalar(value: unknown): value is Scalar {
  return (
    value === null ||
    typeof value === 'boolean' ||
    typeof value === 'number' ||
    typeof value === 'string'
  );
}

function predicates(
  values: unknown,
  kind: 'all' | 'any',
): TransactionPredicate {
  if (Array.isArray(values)) {
    return {
      kind,
      items: values
        .filter(value => value != null && value !== false)
        .map(value => predicates(value, kind)),
    };
  }
  if (!record(values)) throw new Error('Invalid transaction filter');
  const items = Object.entries(values).flatMap(
    ([key, value]): TransactionPredicate[] => {
      if (key === '$and' || key === '$or') {
        return value ? [predicates(value, key === '$and' ? 'all' : 'any')] : [];
      }
      const field = fieldOf(key);
      if (Array.isArray(value)) {
        return [
          {
            kind: 'all',
            items: value.map(condition =>
              predicates({ [key]: condition }, 'all'),
            ),
          },
        ];
      }
      if (!record(value)) {
        if (!isScalar(value)) {
          throw new Error('Invalid transaction filter value');
        }
        return [{ kind: 'comparison', field, op: 'eq', value }];
      }
      const transformed = filterFields(field, value.$transform);
      return Object.entries(value).flatMap(
        ([operator, parameter]): Comparison[] => {
          if (operator === '$transform') return [];
          if (!Object.hasOwn(comparisonOperators, operator)) {
            throw new Error(`Unsupported transaction filter: ${operator}`);
          }
          if (
            !isScalar(parameter) &&
            !(Array.isArray(parameter) && parameter.every(isScalar))
          ) {
            throw new Error('Invalid transaction filter value');
          }
          return [
            {
              kind: 'comparison',
              field: transformed,
              op: comparisonOperators[
                operator as keyof typeof comparisonOperators
              ],
              value: parameter,
              ignoreCase: value.$transform === '$lower',
            },
          ];
        },
      );
    },
  );
  return items.length === 1 ? items[0] : { kind, items };
}

type AggregateOperation = 'sum' | 'avg' | 'min' | 'max' | 'count';

type Projection =
  | { name: string; kind: 'field'; field: TransactionField }
  | { name: string; kind: 'runningTotal' }
  | {
      name: string;
      kind: 'aggregate';
      op: AggregateOperation;
      field: TransactionField | '*';
      alias: string;
    };

function aggregateProjection(
  name: string,
  op: AggregateOperation,
  field: TransactionField | '*',
): Projection {
  return { name, kind: 'aggregate', op, field, alias: '' };
}

function projections(selections: unknown[]): Projection[] {
  return selections.flatMap(expression => {
    if (typeof expression === 'string') {
      return [
        { name: expression, kind: 'field', field: readField(expression) },
      ];
    }
    if (!record(expression)) throw new Error('Invalid transaction projection');
    return Object.entries(expression).map(([name, value]): Projection => {
      if (record(value)) {
        if (typeof value.$sum === 'string') {
          return aggregateProjection(name, 'sum', readField(value.$sum));
        }
        if (typeof value.$avg === 'string') {
          return aggregateProjection(name, 'avg', readField(value.$avg));
        }
        if (typeof value.$min === 'string') {
          return aggregateProjection(name, 'min', readField(value.$min));
        }
        if (typeof value.$max === 'string') {
          return aggregateProjection(name, 'max', readField(value.$max));
        }
        if (value.$sumOver === '$amount') {
          return { name, kind: 'runningTotal' };
        }
        if (typeof value.$count === 'string') {
          return aggregateProjection(
            name,
            'count',
            value.$count === '*' ? '*' : readField(value.$count),
          );
        }
      }
      return { name, kind: 'field', field: readField(value) };
    });
  });
}

function project(
  row: TransactionReadRow,
  selection: Projection[],
): TransactionReadRow {
  const projected: Record<string, unknown> = {};
  for (const projection of selection) {
    if (projection.kind === 'runningTotal') {
      projected[projection.name] = row.__runningTotal;
    } else if (projection.kind === 'aggregate') {
      projected[projection.name] = row[projection.alias];
    } else {
      projected[projection.name] = row[projection.field];
    }
  }
  return {
    ...(selection.some(({ kind }) => kind === 'runningTotal')
      ? { id: row.id }
      : {}),
    ...projected,
    ...(row._unmatched ? { _unmatched: true } : {}),
    ...(Array.isArray(row.subtransactions)
      ? {
          subtransactions: row.subtransactions.map(child =>
            project(child, selection),
          ),
        }
      : {}),
  };
}

// Shared desktop screens still construct Query objects. Lower their transaction
// reads here, in the browser; the hosted route never sees that query language.
export async function readAstroTransactions(query: Record<string, unknown>) {
  const selections = Array.isArray(query.selectExpressions)
    ? query.selectExpressions
    : [];
  const selection =
    selections.length && !selections.includes('*')
      ? projections(selections)
      : null;
  const aggregateProjections =
    selection?.filter(projection => projection.kind === 'aggregate') ?? [];
  const aggregates = aggregateProjections.map((projection, index) => {
    projection.alias = `__agg${index}`;
    return { op: projection.op, field: projection.field };
  });
  const hasRunningTotal =
    selection?.some(({ kind }) => kind === 'runningTotal') ?? false;
  const selectedFields = selection
    ? selection.flatMap(projection =>
        projection.kind === 'field' ? [projection.field] : [],
      )
    : null;
  const fields = hasRunningTotal
    ? [
        ...new Set<TransactionField>([
          ...(selectedFields ?? []),
          'id',
          'amount',
        ]),
      ]
    : selectedFields;
  const dimensions = Array.isArray(query.groupExpressions)
    ? query.groupExpressions.map(readField)
    : [];
  const mode = record(query.tableOptions) ? query.tableOptions.splits : null;
  const common = {
    where: predicates(query.filterExpressions ?? [], 'all'),
    limit: typeof query.limit === 'number' ? query.limit : null,
    offset: typeof query.offset === 'number' ? query.offset : 0,
    splits:
      mode === 'none'
        ? 'roots'
        : mode === 'all'
          ? 'individual'
          : mode === 'grouped'
            ? 'families'
            : 'leaves',
    visibility: query.withDead === true ? 'includingDeleted' : 'live',
  } as const;
  const hasTotals = aggregates.length > 0;
  const spec: TransactionReadSpec =
    hasTotals || dimensions.length
      ? {
          ...common,
          operation: 'totals',
          dimensions,
          fields: fields ?? [],
          ...(aggregates.length ? { aggregates } : {}),
        }
      : {
          ...common,
          operation: 'register',
          fields,
          order: Array.isArray(query.orderExpressions)
            ? query.orderExpressions.flatMap(expression => {
                if (typeof expression === 'string') {
                  return [
                    { field: fieldOf(expression), direction: 'asc' as const },
                  ];
                }
                if (!record(expression)) {
                  throw new Error('Invalid transaction sort');
                }
                return Object.entries(expression).map(([field, direction]) => ({
                  field: fieldOf(field),
                  direction:
                    direction === 'desc' ? ('desc' as const) : ('asc' as const),
                }));
              })
            : [],
        };
  const body = JSON.stringify(spec);
  const rawRows = await reuseAstroBudgetRead(
    `transaction-reads:${body}`,
    async () => {
      const response = await fetch('/api/budget/transaction-reads', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
      });
      if (!response.ok) {
        const error = await response.json().catch(() => null);
        throw new Error(
          typeof error?.error === 'string'
            ? error.error
            : `Transaction read failed (${response.status})`,
        );
      }
      const result: { data: TransactionReadRow[] } = await response.json();
      return result.data;
    },
  );
  const rows: Array<TransactionReadRow & { __runningTotal?: number }> =
    hasRunningTotal
      ? (() => {
          let running = 0;
          return rawRows
            .map((row, index) => {
              return { row, index };
            })
            .reverse()
            .map(({ row, index }) => {
              running += typeof row.amount === 'number' ? row.amount : 0;
              return { row: { ...row, __runningTotal: running }, index };
            })
            .sort((a, b) => a.index - b.index)
            .map(item => item.row);
        })()
      : rawRows;
  let data;
  if (query.calculation === true) {
    const projection = selection?.[0];
    if (!projection || !rows.length) {
      data = null;
    } else if (projection.kind === 'aggregate') {
      data = rows[0][projection.alias] ?? 0;
    } else if (projection.kind === 'runningTotal') {
      data = rows[0].__runningTotal ?? 0;
    } else {
      data = rows[0][projection.field] ?? 0;
    }
  } else {
    data = selection ? rows.map(row => project(row, selection)) : rows;
  }
  return {
    data,
    dependencies: [
      'transactions',
      'accounts',
      'payees',
      'categories',
      'category_groups',
    ],
  };
}
