import { monthEnd } from '#server/budget/budget-activity';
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

export type RegisterReadKind = 'rows' | 'sum' | 'count';

export type RegisterReadQuery = {
  kind: RegisterReadKind;
  account: string | null;
  id: string | null;
  offbudget: number | null;
  closed: number | null;
  cleared: number | null;
  reconciled: number | null;
  search: string;
  limit: number;
  offset: number;
  uncategorized: boolean;
};

export type RegisterReadRow = Record<string, unknown>;

export async function readRegister(
  db: D1Database,
  query: RegisterReadQuery,
): Promise<number | RegisterReadRow[]> {
  const results = await runD1Query<Record<string, unknown>>(
    db,
    `WITH matched AS (
        SELECT t.id, t.date, t.sort_order, t.amount
        ${source}
        WHERE t.tombstone = 0 AND t.pending = 0 AND t.is_child = 0 AND t.date IS NOT NULL
          AND a.tombstone = 0
          AND (?1 IS NULL OR t.account_id = ?1)
          AND (?11 IS NULL OR t.id = ?11)
          AND (?2 IS NULL OR a.offbudget = ?2)
          AND (?3 IS NULL OR a.closed = ?3)
          AND (?4 IS NULL OR t.cleared = ?4)
          AND (?5 IS NULL OR t.reconciled = ?5)
          AND (?10 = 0 OR (a.offbudget = 0 AND t.category_id IS NULL AND t.is_parent = 0 AND
            (${transfer} IS NULL OR pa.offbudget = 1)))
          AND (?6 = '' OR instr(lower(coalesce(p.name, pa.name, t.description, t.imported_description, '')), lower(?6)) > 0
            OR instr(lower(coalesce(t.notes, '')), lower(?6)) > 0
            OR instr(lower(coalesce(c.name, '')), lower(?6)) > 0
            OR instr(lower(a.name), lower(?6)) > 0)
      ), roots AS (
        SELECT id, date, sort_order FROM matched WHERE ?9 = 'rows'
        ORDER BY date DESC, sort_order DESC, id DESC LIMIT ?7 OFFSET ?8
      ), register AS (
        SELECT NULL AS total, roots.date AS root_date, roots.sort_order AS root_order, roots.id AS root_id,
          t.id, t.date, t.account_id AS account, t.payee_id AS payee, t.category_id AS category,
          t.amount, t.notes, t.imported_description AS imported_payee, t.sort_order, t.is_parent, t.is_child,
          t.parent_id, t.cleared, t.reconciled, t.starting_balance_flag, t.transferred_id AS transfer_id
        FROM roots JOIN budget_transactions t ON t.id = roots.id
          OR (t.parent_id = roots.id AND t.is_child = 1 AND t.tombstone = 0)
      )
      SELECT * FROM register
      UNION ALL
      SELECT CASE WHEN ?9 = 'sum' THEN COALESCE(SUM(amount), 0) ELSE COUNT(*) END,
        NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL
      FROM matched HAVING ?9 != 'rows'
      ORDER BY root_date DESC, root_order DESC, root_id DESC, is_child, sort_order, id`,
    [
      query.account,
      query.offbudget,
      query.closed,
      query.cleared,
      query.reconciled,
      query.search,
      query.limit,
      query.offset,
      query.kind,
      Number(query.uncategorized),
      query.id,
    ],
  );
  if (query.kind !== 'rows') return Number(results[0]?.total ?? 0);
  return results.map(
    ({
      total: _total,
      root_date: _date,
      root_order: _order,
      root_id: _id,
      ...row
    }) => row,
  );
}

export type ForecastTransaction = {
  id: string;
  account: string;
  payee: string | null;
  category: string | null;
  amount: number;
  date: string;
  notes: string | null;
  cleared: boolean;
  reconciled: boolean;
  imported_payee: string | null;
  imported_id: string | null;
  is_parent: boolean;
  is_child: boolean;
  transfer_id: string | null;
  schedule: string | null;
};

function isoDate(value: number) {
  const text = String(value);
  return `${text.slice(0, 4)}-${text.slice(4, 6)}-${text.slice(6, 8)}`;
}

export async function readForecastTransactions(
  db: D1Database,
  accountIds?: readonly string[],
): Promise<ForecastTransaction[]> {
  if (accountIds !== undefined && accountIds.length === 0) return [];
  const rows = await runD1Query<Record<string, unknown>>(
    db,
    `SELECT t.id, t.account_id AS account, t.payee_id AS payee,
       t.category_id AS category, t.amount, t.date, t.notes, t.cleared, t.reconciled,
       t.imported_description AS imported_payee, t.financial_id AS imported_id,
       t.is_parent, t.is_child, t.transferred_id AS transfer_id, t.schedule
     ${source}
     WHERE t.tombstone = 0 AND t.pending = 0 AND t.is_child = 0 AND t.date IS NOT NULL
     ORDER BY t.date, t.id`,
  );
  return rows
    .filter(row => !accountIds || accountIds.includes(String(row.account)))
    .map(row => ({
      id: String(row.id),
      account: String(row.account),
      payee: row.payee == null ? null : String(row.payee),
      category: row.category == null ? null : String(row.category),
      amount: Number(row.amount ?? 0),
      date: isoDate(Number(row.date)),
      notes: row.notes == null ? null : String(row.notes),
      cleared: Boolean(row.cleared),
      reconciled: Boolean(row.reconciled),
      imported_payee:
        row.imported_payee == null ? null : String(row.imported_payee),
      imported_id: row.imported_id == null ? null : String(row.imported_id),
      is_parent: Boolean(row.is_parent),
      is_child: Boolean(row.is_child),
      transfer_id: row.transfer_id == null ? null : String(row.transfer_id),
      schedule: row.schedule == null ? null : String(row.schedule),
    }));
}

export type ActivityTransaction = {
  id: string;
  date: number;
  amount: number;
  notes: string | null;
  isSplit: number;
  account: string;
  accountId: string;
  payee: string | null;
};

export type BudgetActivityPage = {
  id: string;
  name: string;
  count: number;
  amount: number;
  page: number;
  hasNext: boolean;
  transactions: ActivityTransaction[];
};

export async function readBudgetActivity(
  db: D1Database,
  month: number,
  category: string,
  page: number,
): Promise<BudgetActivityPage | null> {
  const start = month * 100 + 1;
  const end = monthEnd(month);
  const pageSize = 50;
  const [summary, rows] = await db.batch([
    db
      .prepare(`SELECT c.id, c.name, COUNT(activity.id) AS count, COALESCE(SUM(activity.amount), 0) AS amount
      FROM budget_categories c JOIN budget_category_groups g ON g.id = c.category_group_id AND g.tombstone = 0
      LEFT JOIN budget_activity activity ON activity.category = c.id AND activity.date BETWEEN ?1 AND ?2
      WHERE c.id = ?3 AND c.tombstone = 0 GROUP BY c.id`)
      .bind(start, end, category),
    db
      .prepare(`SELECT t.id, t.date, t.amount, t.notes, t.isSplit, t.account, t.account_id AS accountId,
        COALESCE(p.name, transfer.name, t.description, t.imported_description) AS payee
      FROM budget_activity t
      LEFT JOIN budget_payees p ON p.id = t.payee_id
      LEFT JOIN budget_accounts transfer ON transfer.id = p.transfer_acct
      WHERE t.category = ?3 AND t.date BETWEEN ?1 AND ?2
      ORDER BY t.date DESC, t.id DESC LIMIT ?4 OFFSET ?5`)
      .bind(start, end, category, pageSize, (page - 1) * pageSize),
  ]);
  const [details] = summary.results as {
    id: string;
    name: string;
    count: number;
    amount: number;
  }[];
  if (!details) return null;
  return {
    ...details,
    page,
    hasNext: page * pageSize < details.count,
    transactions: rows.results as ActivityTransaction[],
  };
}

export async function readLedgerTransfer(
  db: D1Database,
  id: string,
  account: string | null,
) {
  return db
    .prepare(`SELECT t.id, other.id AS pairedId, t.date, t.amount, a.name AS account,
      b.name AS pairedAccount, a.id AS accountId, b.id AS pairedAccountId,
      CASE WHEN a.offbudget = 0 THEN t.category_id ELSE other.category_id END AS category,
      COALESCE(t.notes, '') AS notes, r.revision
    FROM budget_transactions t
    JOIN budget_transactions other ON other.id = t.transferred_id AND other.transferred_id = t.id
    JOIN budget_accounts a ON a.id = t.account_id AND a.tombstone = 0 AND a.closed = 0
    JOIN budget_accounts b ON b.id = other.account_id AND b.tombstone = 0 AND b.closed = 0
    JOIN budget_revisions r ON r.id = 'hosted-budget'
    WHERE t.id = ?1 AND (?2 IS NULL OR t.account_id = ?2)
      AND a.id != b.id AND t.amount != 0 AND t.amount = -other.amount
      AND t.tombstone = 0 AND t.pending = 0 AND t.reconciled = 0
      AND other.tombstone = 0 AND other.pending = 0 AND other.reconciled = 0
      AND t.is_parent = 0 AND t.is_child = 0 AND t.starting_balance_flag = 0
      AND other.is_parent = 0 AND other.is_child = 0 AND other.starting_balance_flag = 0`)
    .bind(id, account)
    .first<{
      id: string;
      pairedId: string;
      date: number | null;
      amount: number;
      account: string;
      pairedAccount: string;
      accountId: string;
      pairedAccountId: string;
      category: string | null;
      notes: string;
      revision: number;
    }>();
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
    const aggregates = spec.aggregates ?? [];
    const aggregateSelect = aggregates.length
      ? aggregates.map(({ op, field }, index) => {
          const alias = `__agg${index}`;
          return op === 'count' && field === '*'
            ? `COUNT(*) AS "${alias}"`
            : `${op.toUpperCase()}(${column(field as TransactionField)}) AS "${alias}"`;
        })
      : ['COALESCE(SUM(t.amount), 0) AS total', 'COUNT(*) AS count'];
    return decodeRows(
      await runD1Query<TransactionReadRow>(
        db,
        `SELECT ${[...select, ...aggregateSelect].join(', ')} ${source} WHERE ${where}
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
