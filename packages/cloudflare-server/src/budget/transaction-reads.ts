import type {
  TransactionField,
  TransactionPredicate,
  TransactionReadRow,
  TransactionReadSpec,
} from '#server/budget/transaction-read-spec';
import { runD1Query } from '#server/effect-d1';

const date =
  "printf('%04d-%02d-%02d', t.date / 10000, t.date / 100 % 100, t.date % 100)";
const transfer = 'COALESCE(p.transfer_acct, other.account_id)';
const columns = {
  id: 't.id',
  date,
  month: `substr(${date}, 1, 7)`,
  year: `substr(${date}, 1, 4)`,
  amount: 't.amount',
  absAmount: 'abs(t.amount)',
  wholeAmount: 'abs(t.amount / 100)',
  negatedAmount: '-t.amount',
  account: 't.account_id',
  'account.name': 'a.name',
  'account.offbudget': 'a.offbudget',
  'account.closed': 'a.closed',
  payee: 'p.id',
  'payee.name': 'COALESCE(pa.name, p.name)',
  'payee.transfer_acct': transfer,
  'payee.transfer_acct.name': 'pa.name',
  'payee.transfer_acct.offbudget': 'pa.offbudget',
  category: 'c.id',
  'category.name': 'c.name',
  'category.hidden': 'c.hidden',
  'category.is_income': 'c.is_income',
  'category.group': 'g.id',
  'category.group.name': 'g.name',
  'category.group.hidden': 'g.hidden',
  notes: 't.notes',
  imported_payee: 't.imported_description',
  imported_id: 't.financial_id',
  error: 't.error',
  raw_synced_data: 't.raw_synced_data',
  schedule: 't.schedule',
  transfer_id: 't.transferred_id',
  parent_id: 'CASE WHEN t.is_child = 1 THEN t.parent_id END',
  is_parent: 't.is_parent',
  is_child: 't.is_child',
  starting_balance_flag: 't.starting_balance_flag',
  cleared: 't.cleared',
  reconciled: 't.reconciled',
  tombstone: 't.tombstone',
  sort_order: 't.sort_order',
} satisfies Record<TransactionField, string>;

const rowFields = [
  'id',
  'date',
  'amount',
  'account',
  'payee',
  'category',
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
] as const satisfies readonly TransactionField[];
const booleanFields = [
  'is_parent',
  'is_child',
  'starting_balance_flag',
  'cleared',
  'reconciled',
  'tombstone',
  'account.offbudget',
  'account.closed',
  'payee.transfer_acct.offbudget',
  'category.hidden',
  'category.is_income',
  'category.group.hidden',
] as const;
const column = (field: TransactionField) =>
  booleanFields.some(value => value === field)
    ? `COALESCE(${columns[field]}, 0)`
    : columns[field];

const source = `FROM budget_transactions t
  JOIN budget_accounts a ON a.id = t.account_id
  LEFT JOIN budget_transactions other ON other.id = t.transferred_id AND other.tombstone = 0
  LEFT JOIN budget_records pm ON pm.table_name = 'payee_mapping' AND pm.record_key = t.payee_id
  LEFT JOIN budget_payees p ON p.id = COALESCE(json_extract(pm.row_json, '$.targetId'), t.payee_id,
    (SELECT id FROM budget_payees WHERE transfer_acct = other.account_id AND tombstone = 0 ORDER BY id LIMIT 1)) AND p.tombstone = 0
  LEFT JOIN budget_accounts pa ON pa.id = ${transfer} AND pa.tombstone = 0
  LEFT JOIN budget_records cm ON cm.table_name = 'category_mapping' AND cm.record_key = t.category_id
  LEFT JOIN budget_categories c ON t.is_parent = 0 AND c.id = COALESCE(json_extract(cm.row_json, '$.transferId'), t.category_id) AND c.tombstone = 0
  LEFT JOIN budget_category_groups g ON g.id = c.category_group_id AND g.tombstone = 0`;

const operators = {
  eq: 'IS',
  ne: 'IS NOT',
  gt: '>',
  gte: '>=',
  lt: '<',
  lte: '<=',
  like: 'LIKE',
  notLike: 'NOT LIKE',
} as const;
type Parameter = string | number | null;
type RegexMatches = Map<TransactionPredicate, string[]>;

function whereSql(
  predicate: TransactionPredicate,
  bindings: Parameter[],
  regex?: RegexMatches,
): string {
  if (predicate.kind !== 'comparison') {
    if (!predicate.items.length) return '1'; // An empty condition list means no filter.
    return (
      '(' +
      predicate.items
        .map(item => whereSql(item, bindings, regex))
        .join(predicate.kind === 'all' ? ' AND ' : ' OR ') +
      ')'
    );
  }
  const { field, op, value, ignoreCase } = predicate;
  if (op === 'regex') {
    if (!regex) return '1';
    bindings.push(JSON.stringify(regex.get(predicate) ?? []));
    return 't.id IN (SELECT value FROM json_each(?))';
  }
  const expression = ignoreCase ? `lower(${column(field)})` : column(field);
  const normalize = (input: Parameter | boolean) => {
    if (typeof input === 'boolean') return Number(input);
    if (typeof input === 'string') {
      const text =
        field === 'month'
          ? input.slice(0, 7)
          : field === 'year'
            ? input.slice(0, 4)
            : input;
      return ignoreCase ? text.toLowerCase() : text;
    }
    return input;
  };
  if (op === 'in' || op === 'notIn') {
    if (!Array.isArray(value)) {
      throw new InvalidTransactionRead('Expected a list of filter values');
    }
    bindings.push(JSON.stringify(value.map(normalize)));
    return `${op === 'notIn' ? 'NOT ' : ''}EXISTS (SELECT 1 FROM json_each(?) WHERE ${expression} IS value)`;
  }
  if (Array.isArray(value)) {
    throw new InvalidTransactionRead('Expected one filter value');
  }
  if (op === 'like' || op === 'notLike') {
    if (typeof value !== 'string') {
      throw new InvalidTransactionRead('Expected a text pattern');
    }
    // Escape an unpaired final slash so SQLite treats it as a literal slash.
    bindings.push(
      String(normalize(value)).replace(/(?<!\\)((?:\\\\)*)\\$/, '$1\\\\'),
    );
    return `${expression} ${operators[op]} ? ESCAPE '\\'`;
  }
  bindings.push(normalize(value as Parameter | boolean));
  return `${expression} ${operators[op]} ?`;
}

export class InvalidTransactionRead extends Error {}

function regexPredicates(
  predicate: TransactionPredicate,
): Array<Extract<TransactionPredicate, { kind: 'comparison' }>> {
  if (predicate.kind === 'comparison') {
    return predicate.op === 'regex' ? [predicate] : [];
  }
  return predicate.items.flatMap(regexPredicates);
}

async function matchRegex(
  db: D1Database,
  predicate: TransactionPredicate,
  base: string,
) {
  const predicates = regexPredicates(predicate);
  if (!predicates.length) return undefined;
  if (predicates.length > 16) {
    throw new InvalidTransactionRead('Too many regular-expression filters');
  }
  const expressions = predicates.map(({ value, ignoreCase }) => {
    if (typeof value !== 'string' || value.length > 512) {
      throw new InvalidTransactionRead('Invalid regular expression');
    }
    try {
      return new RegExp(value, ignoreCase ? 'i' : undefined);
    } catch {
      throw new InvalidTransactionRead('Invalid regular expression');
    }
  });
  const fields = predicates.map(
    ({ field }, index) => `${column(field)} AS r${index}`,
  );
  const bindings: Parameter[] = [];
  const broad = whereSql(predicate, bindings);
  const matches: RegexMatches = new Map(predicates.map(item => [item, []]));
  for (let offset = 0; offset <= 50000; offset += 1000) {
    const rows = await runD1Query<TransactionReadRow>(
      db,
      `SELECT t.id, ${fields.join(', ')} ${source} WHERE ${base} AND ${broad} ORDER BY t.id LIMIT 1000 OFFSET ?`,
      [...bindings, offset],
    );
    if (offset === 50000 && rows.length) {
      throw new InvalidTransactionRead(
        'Narrow the regular-expression filter to 50000 transactions',
      );
    }
    for (const row of rows) {
      predicates.forEach((item, index) => {
        const value = row[`r${index}`];
        if (
          typeof row.id === 'string' &&
          typeof value === 'string' &&
          expressions[index].test(value)
        ) {
          matches.get(item)?.push(row.id);
        }
      });
    }
    if (rows.length < 1000) break;
  }
  return matches;
}

const defaultOrder =
  't.date DESC, t.starting_balance_flag ASC, t.sort_order DESC, t.id ASC';
function decodeRows(rows: readonly TransactionReadRow[]) {
  return rows.map(row => {
    for (const field of booleanFields) {
      if (Object.hasOwn(row, field)) row[field] = row[field] === 1;
    }
    if (typeof row.error === 'string') {
      try {
        row.error = JSON.parse(row.error);
      } catch {
        row.error = null;
      }
    }
    return row;
  });
}

export async function readTransactions(
  db: D1Database,
  spec: TransactionReadSpec,
) {
  const base = `t.date IS NOT NULL AND t.pending = 0 AND (t.is_child = 0 OR t.parent_id IS NOT NULL)${spec.visibility === 'live' ? ' AND t.tombstone = 0 AND a.tombstone = 0' : ''}`;
  const split =
    spec.splits === 'roots'
      ? ' AND t.is_child = 0'
      : spec.splits === 'leaves' ||
          (spec.operation === 'totals' && spec.splits === 'families')
        ? ' AND t.is_parent = 0'
        : '';
  const regex = await matchRegex(db, spec.where, base + split);
  const parameters: Parameter[] = [];
  const predicate = whereSql(spec.where, parameters, regex);
  const where = `${base}${split} AND ${predicate}`;
  const page = [spec.limit ?? -1, spec.offset];
  if (spec.operation === 'totals') {
    const fields = [...new Set([...spec.fields, ...spec.dimensions])];
    const select = fields.map(field => `${column(field)} AS "${field}"`);
    const group = spec.dimensions.map(column).join(', ');
    return decodeRows(
      await runD1Query<TransactionReadRow>(
        db,
        `SELECT ${[...select, 'COALESCE(SUM(t.amount), 0) AS total', 'COUNT(*) AS count'].join(', ')} ${source} WHERE ${where}
      ${group ? `GROUP BY ${group} ORDER BY ${group}` : ''} LIMIT ? OFFSET ?`,
        [...parameters, ...page],
      ),
    );
  }

  const fields = spec.fields ?? rowFields;
  const select = fields
    .map(field => `${column(field)} AS "${field}"`)
    .join(', ');
  const order = spec.order.length
    ? [
        ...spec.order.map(
          ({ field, direction }) =>
            `${column(field)} ${direction === 'desc' ? 'DESC' : 'ASC'}`,
        ),
        't.id',
      ].join(', ')
    : defaultOrder;
  if (spec.splits !== 'families') {
    return decodeRows(
      await runD1Query<TransactionReadRow>(
        db,
        `SELECT ${select} ${source} WHERE ${where} ORDER BY ${order} LIMIT ? OFFSET ?`,
        [...parameters, ...page],
      ),
    );
  }

  const matches = 'CASE WHEN t.is_child = 1 THEN t.parent_id ELSE t.id END';
  // Page roots, not individual split rows. Include siblings and flag those
  // that did not satisfy the filter, so the register can render the family.
  const roots = await runD1Query<{ id: string }>(
    db,
    `WITH matching_roots AS (SELECT DISTINCT ${matches} AS id ${source} WHERE ${where})
     SELECT t.id ${source} JOIN matching_roots roots ON roots.id = t.id
     WHERE ${base} AND t.is_child = 0 ORDER BY ${order} LIMIT ? OFFSET ?`,
    [...parameters, ...page],
  );
  if (!roots.length) return [];
  const rows = decodeRows(
    await runD1Query<TransactionReadRow>(
      db,
      `SELECT ${select}, t.id AS __id, ${matches} AS __root, COALESCE((${predicate}), 0) AS __matched
     ${source} WHERE ${base} AND ${matches} IN (SELECT value FROM json_each(?)) ORDER BY ${order}`,
      [...parameters, JSON.stringify(roots.map(root => root.id))],
    ),
  );
  const families = new Map<
    string,
    { root?: TransactionReadRow; children: TransactionReadRow[] }
  >();
  for (const { __id, __root, __matched, ...row } of rows) {
    const key = String(__root);
    const family = families.get(key) ?? { children: [] };
    if (!__matched) row._unmatched = true;
    if (__id === __root) family.root = row;
    else family.children.push(row);
    families.set(key, family);
  }
  return roots.flatMap(({ id }) => {
    const family = families.get(id);
    return family?.root
      ? [{ ...family.root, subtransactions: family.children }]
      : [];
  });
}
