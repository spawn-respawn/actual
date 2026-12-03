import {
  compileQuery,
  defaultConstructQuery,
  isAggregateQuery,
} from './aql-compiler.mjs';
import {
  bindAqlFilterValues,
  broadenRegexFilters,
  expandOneofFilters,
  hasRegexFilter,
  matchesAqlFilters,
  quoteAqlExpressionStrings,
  regexFilterFields,
} from './aql-regex';
import { aqlSchema, customizeAqlQuery } from './aql-schema';
import type { AqlTableName } from './aql-schema';

type QueryRecord = Record<string, unknown>;
type SqlValue = string | number | null;
type DatabaseColumn = { name: string };

const physicalTables: Partial<Record<AqlTableName, string>> = {
  transactions: 'budget_transactions',
  accounts: 'budget_accounts',
  categories: 'budget_categories',
  category_groups: 'budget_category_groups',
  payees: 'budget_payees',
};

const physicalColumns: Partial<Record<AqlTableName, Record<string, string>>> = {
  transactions: {
    account: 'account_id',
    category: 'category_id',
    payee: 'payee_id',
    imported_id: 'financial_id',
    transfer_id: 'transferred_id',
  },
  categories: { group: 'category_group_id' },
};

const defaults: Partial<Record<AqlTableName, Record<string, SqlValue>>> = {
  transactions: {
    amount: 0,
    is_parent: 0,
    is_child: 0,
    starting_balance_flag: 0,
    cleared: 1,
    reconciled: 0,
    tombstone: 0,
  },
  accounts: { offbudget: 0, closed: 0, tombstone: 0 },
  categories: {
    is_income: 0,
    hidden: 0,
    tombstone: 0,
    template_settings: '{"source":"notes"}',
  },
  category_groups: { is_income: 0, hidden: 0, tombstone: 0 },
  payees: { favorite: 0, learn_categories: 0, tombstone: 0 },
};

function sqlString(value: string) {
  return `'${value.replaceAll("'", "''")}'`;
}

function restoreAqlLiterals(
  sql: string,
  replacements: Map<string, string>,
): string {
  let result = sql;
  for (const [marker, value] of replacements) {
    result = result.replaceAll(sqlString(marker), sqlString(value));
  }
  return result;
}

function splitFunctionArguments(value: string): string[] {
  const args: string[] = [];
  let depth = 0;
  let quote: string | null = null;
  let start = 0;
  for (let index = 0; index < value.length; index++) {
    const char = value[index];
    if (quote) {
      if (char === quote && value[index + 1] === quote) index++;
      else if (char === quote) quote = null;
    } else if (char === "'" || char === '"') {
      quote = char;
    } else if (char === '(') {
      depth++;
    } else if (char === ')') {
      depth--;
    } else if (char === ',' && depth === 0) {
      args.push(value.slice(start, index).trim());
      start = index + 1;
    }
  }
  args.push(value.slice(start).trim());
  return args;
}

function rewriteSqlFunctions(sql: string): string {
  const names = new Set(['UNICODE_LOWER', 'NORMALISE', 'UNICODE_LIKE']);
  let output = '';
  let index = 0;
  while (index < sql.length) {
    if (sql[index] === "'" || sql[index] === '"') {
      const quote = sql[index];
      output += sql[index++];
      while (index < sql.length) {
        const char = sql[index++];
        output += char;
        if (char === quote) {
          if (sql[index] === quote) output += sql[index++];
          else break;
        }
      }
      continue;
    }
    const match = /^[A-Z_][A-Z_0-9]*/i.exec(sql.slice(index));
    if (!match) {
      output += sql[index++];
      continue;
    }
    const name = match[0];
    const afterName = index + name.length;
    let open = afterName;
    while (sql[open] === ' ') open++;
    if (!names.has(name.toUpperCase()) || sql[open] !== '(') {
      output += name;
      index = afterName;
      continue;
    }
    let depth = 1;
    let quote: string | null = null;
    let close = open + 1;
    for (; close < sql.length && depth > 0; close++) {
      const char = sql[close];
      if (quote) {
        if (char === quote && sql[close + 1] === quote) close++;
        else if (char === quote) quote = null;
      } else if (char === "'" || char === '"') {
        quote = char;
      } else if (char === '(') {
        depth++;
      } else if (char === ')') {
        depth--;
      }
    }
    if (depth !== 0) throw new Error(`Malformed AQL function ${name}`);
    const args = splitFunctionArguments(sql.slice(open + 1, close - 1)).map(
      rewriteSqlFunctions,
    );
    const upperName = name.toUpperCase();
    if (upperName === 'UNICODE_LIKE') {
      if (args.length !== 2) throw new Error('Invalid AQL LIKE expression');
      output += `(${args[1]} LIKE ${args[0]} COLLATE NOCASE)`;
    } else {
      if (args.length !== 1) throw new Error(`Invalid AQL ${name} expression`);
      output += `LOWER(${args[0]})`;
    }
    index = close;
  }
  return output;
}

function validateQuery(query: QueryRecord) {
  const table = query.table;
  if (typeof table !== 'string' || !(table in aqlSchema)) {
    throw new Error(`Unsupported AQL table: ${String(table)}`);
  }
  for (const property of ['limit', 'offset'] as const) {
    const value = query[property];
    if (
      value != null &&
      (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0)
    ) {
      throw new Error(`Invalid AQL ${property}`);
    }
  }
  if (typeof query.limit === 'number' && query.limit > 50_000) {
    throw new Error('AQL limit exceeds 50000 rows');
  }
  if (typeof query.offset === 'number' && query.offset > 1_000_000) {
    throw new Error('AQL offset exceeds 1000000 rows');
  }
  let nodes = 0;
  function visit(value: unknown, depth: number) {
    if (++nodes > 20_000 || depth > 40) {
      throw new Error('AQL query is too complex');
    }
    if (typeof value === 'string') {
      if (value.length > 10_000) throw new Error('AQL string is too long');
      return;
    }
    if (Array.isArray(value)) {
      for (const item of value) visit(item, depth + 1);
      return;
    }
    if (value && typeof value === 'object') {
      for (const [key, child] of Object.entries(value as QueryRecord)) {
        if (key.length > 512 || key.includes('\0')) {
          throw new Error('Invalid AQL expression key');
        }
        if (key[0] !== '$' && !/^[A-Za-z_][A-Za-z0-9_.]*$/.test(key)) {
          throw new Error(`Invalid AQL alias: ${key}`);
        }
        visit(child, depth + 1);
      }
    }
  }
  visit(query, 0);
}

async function getColumns(DB: D1Database, table: string): Promise<Set<string>> {
  const columns = await DB.prepare(
    `PRAGMA table_info(${table})`,
  ).all<DatabaseColumn>();
  return new Set(columns.results.map(column => column.name));
}

async function physicalCte(
  DB: D1Database,
  table: AqlTableName,
): Promise<string> {
  const physicalTable = physicalTables[table];
  if (!physicalTable) {
    throw new Error(`No D1 source is configured for ${table}`);
  }
  const columns = await getColumns(DB, physicalTable);
  const mappings = physicalColumns[table] ?? {};
  const tableFields = aqlSchema[table];
  const fields = Object.keys(tableFields).map(fieldName => {
    if (
      table === 'payees' &&
      fieldName === 'name' &&
      columns.has('transfer_acct')
    ) {
      return 'COALESCE((SELECT __accounts.name FROM budget_accounts __accounts WHERE __accounts.id = budget_payees.transfer_acct AND COALESCE(__accounts.tombstone, 0) = 0), budget_payees.name) AS "name"';
    }
    if (
      table === 'transactions' &&
      fieldName === 'payee' &&
      columns.has('payee_id')
    ) {
      const linkedPayee = columns.has('transferred_id')
        ? `(SELECT p.id FROM budget_transactions other JOIN budget_payees p ON p.transfer_acct = other.account_id AND p.tombstone = 0
          WHERE other.id = budget_transactions.transferred_id AND other.tombstone = 0 ORDER BY p.id LIMIT 1)`
        : 'NULL';
      return `COALESCE((SELECT json_extract(m.row_json, '$.targetId') FROM budget_records m
        WHERE m.table_name = 'payee_mapping' AND m.record_key = budget_transactions.payee_id), payee_id, ${linkedPayee}) AS payee`;
    }
    if (
      table === 'transactions' &&
      fieldName === 'category' &&
      columns.has('category_id')
    ) {
      return `CASE WHEN is_parent = 1 THEN NULL ELSE COALESCE((SELECT json_extract(m.row_json, '$.transferId') FROM budget_records m
        WHERE m.table_name = 'category_mapping' AND m.record_key = budget_transactions.category_id), category_id) END AS category`;
    }
    if (table === 'transactions' && fieldName === 'parent_id') {
      return columns.has('parent_id')
        ? 'CASE WHEN is_child = 1 THEN parent_id ELSE NULL END AS parent_id'
        : 'NULL AS parent_id';
    }
    const column = mappings[fieldName] ?? fieldName;
    if (columns.has(column)) return `"${column}" AS "${fieldName}"`;
    const defaultValue = defaults[table]?.[fieldName];
    const sqlDefault =
      typeof defaultValue === 'string'
        ? sqlString(defaultValue)
        : String(defaultValue ?? 'NULL');
    return `${sqlDefault} AS "${fieldName}"`;
  });
  let from = `FROM ${physicalTable}`;
  if (table === 'payees' && columns.has('transfer_acct')) {
    from +=
      ' WHERE transfer_acct IS NULL OR EXISTS (SELECT 1 FROM budget_accounts __accounts WHERE __accounts.id = budget_payees.transfer_acct AND COALESCE(__accounts.tombstone, 0) = 0)';
  }
  if (table === 'transactions') {
    const conditions = [
      columns.has('date') ? 'date IS NOT NULL' : '1',
      columns.has('account_id') ? 'account_id IS NOT NULL' : '1',
      columns.has('pending') ? 'coalesce(pending, 0) = 0' : '1',
      columns.has('is_child') && columns.has('parent_id')
        ? '(is_child = 0 OR parent_id IS NOT NULL)'
        : '1',
    ];
    from += ` WHERE ${conditions.join(' AND ')}`;
  }
  return `aql_${table} AS (SELECT ${fields.join(', ')} ${from})`;
}

function recordCte(table: AqlTableName): string {
  const fields = Object.keys(aqlSchema[table]).map(fieldName => {
    const value =
      fieldName === 'id'
        ? 'record_key'
        : `json_extract(row_json, '$.${fieldName}')`;
    return `${value} AS "${fieldName}"`;
  });
  return `aql_${table} AS (SELECT ${fields.join(', ')} FROM budget_records WHERE table_name = ${sqlString(table)})`;
}

async function makeCtes(
  DB: D1Database,
  dependencies: string[],
  regexIds?: string[],
) {
  const ctes = await Promise.all(
    dependencies.map(table => {
      if (!(table in aqlSchema)) {
        throw new Error(`Invalid AQL dependency: ${table}`);
      }
      const aqlTable = table as AqlTableName;
      return physicalTables[aqlTable]
        ? physicalCte(DB, aqlTable)
        : Promise.resolve(recordCte(aqlTable));
    }),
  );
  if (regexIds) {
    ctes.push('aql_regex_ids(id) AS (SELECT value FROM json_each(?))');
  }
  return `WITH ${ctes.join(', ')}`;
}

function convertParameter(value: unknown, type: string | undefined): SqlValue {
  if (value == null) return null;
  if (type === 'boolean') return value ? 1 : 0;
  if (type === 'date' || type === 'date-month' || type === 'date-year') {
    if (typeof value !== 'string') {
      throw new Error('Invalid AQL date parameter');
    }
    const precision =
      type === 'date'
        ? /^\d{4}-\d{2}-\d{2}$/
        : type === 'date-month'
          ? /^\d{4}-\d{2}$/
          : /^\d{4}$/;
    if (!precision.test(value)) throw new Error('Invalid AQL date parameter');
    return Number(
      value
        .replaceAll('-', '')
        .slice(0, type === 'date' ? 8 : type === 'date-month' ? 6 : 4),
    );
  }
  if (
    type === 'integer' &&
    (typeof value !== 'number' || !Number.isInteger(value))
  ) {
    throw new Error('Invalid AQL integer parameter');
  }
  if (type === 'id' && typeof value !== 'string') {
    throw new Error('Invalid AQL id parameter');
  }
  if (type === 'json') return JSON.stringify(value);
  if (typeof value === 'string' || typeof value === 'number') return value;
  if (typeof value === 'boolean') return value ? 1 : 0;
  throw new Error('Invalid AQL parameter');
}

type AqlOutputValue =
  | string
  | number
  | boolean
  | null
  | Record<string, unknown>
  | unknown[]
  | AqlOutputRow[];
type AqlOutputRow = Record<string, AqlOutputValue>;

function convertOutput(value: unknown, type: unknown): AqlOutputValue {
  if (value === null || value === undefined) {
    return type === 'boolean' ? false : null;
  }
  if (type === 'boolean') return value === 1;
  if (type === 'date' || type === 'date-month' || type === 'date-year') {
    if (typeof value === 'string' && /^\d{4}(-\d{2})?(-\d{2})?$/.test(value)) {
      return type === 'date-year'
        ? value.slice(0, 4)
        : type === 'date-month'
          ? value.slice(0, 7)
          : value.slice(0, 10);
    }
    const digits = String(value).padStart(
      type === 'date-year' ? 4 : type === 'date-month' ? 6 : 8,
      '0',
    );
    return type === 'date-year'
      ? digits.slice(0, 4)
      : type === 'date-month'
        ? `${digits.slice(0, 4)}-${digits.slice(4, 6)}`
        : `${digits.slice(0, 4)}-${digits.slice(4, 6)}-${digits.slice(6, 8)}`;
  }
  if (type === 'json' || type === 'json/fallback') {
    if (typeof value !== 'string') return value as AqlOutputValue;
    try {
      const parsed: unknown = JSON.parse(value);
      return parsed as AqlOutputValue;
    } catch {
      return type === 'json/fallback' ? value : null;
    }
  }
  if (
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean'
  ) {
    return value;
  }
  if (Array.isArray(value)) return value;
  if (value && typeof value === 'object') {
    return value as Record<string, unknown>;
  }
  throw new Error('Unsupported D1 AQL result value');
}

function convertRows(
  rows: Array<Record<string, unknown>>,
  outputTypes: Map<string, string | number | null>,
): AqlOutputRow[] {
  return rows.map(row =>
    Object.fromEntries(
      Object.entries(row).map(([key, value]) => [
        key,
        convertOutput(value, outputTypes.get(key)),
      ]),
    ),
  );
}

function queryParameters(
  query: QueryRecord,
  namedParameters: Array<{ paramName: string; paramType?: string }>,
): SqlValue[] {
  const parameters =
    query.params && typeof query.params === 'object'
      ? (query.params as QueryRecord)
      : {};
  return namedParameters.map(param => {
    if (!(param.paramName in parameters)) {
      throw new Error(`AQL parameter ${param.paramName} is required`);
    }
    return convertParameter(parameters[param.paramName], param.paramType);
  });
}

async function collectRegexMatches(
  DB: D1Database,
  query: QueryRecord,
  queryState: QueryRecord,
  filters: unknown[],
): Promise<string[]> {
  const fields = regexFilterFields(filters);
  const extraFields = [...fields].filter(field => field.includes('.'));
  const matches: string[] = [];
  const batchSize = 5_000;
  const scanLimit = 50_000;
  for (let offset = 0; ; offset += batchSize) {
    const candidateState = {
      ...queryState,
      filterExpressions: (queryState.filterExpressions as unknown[]).map(
        broadenRegexFilters,
      ),
      selectExpressions: ['*', ...extraFields],
      groupExpressions: [],
      orderExpressions: ['id'],
      calculation: false,
      limit: batchSize,
      offset,
    };
    const { sqlPieces, state } = compileQuery(candidateState, aqlSchema, {
      tableViews: name => `aql_${name}`,
      tableFilters: () => [],
    });
    const ctes = await makeCtes(DB, state.dependencies);
    const bindings = queryParameters(query, state.namedParameters);
    const result = bindings.length
      ? await DB.prepare(
          `${ctes} ${rewriteSqlFunctions(defaultConstructQuery(candidateState, state, sqlPieces))}`,
        )
          .bind(...(bindings as never[]))
          .all<Record<string, unknown>>()
      : await DB.prepare(
          `${ctes} ${rewriteSqlFunctions(defaultConstructQuery(candidateState, state, sqlPieces))}`,
        ).all<Record<string, unknown>>();
    const rows = convertRows(result.results, state.outputTypes);
    for (const row of rows) {
      if (matchesAqlFilters(row, filters) && typeof row.id === 'string') {
        matches.push(row.id);
      }
    }
    if (rows.length < batchSize) return matches;
    if (offset + rows.length >= scanLimit) {
      const probeState = { ...candidateState, limit: 1, offset: scanLimit };
      const probe = compileQuery(probeState, aqlSchema, {
        tableViews: name => `aql_${name}`,
        tableFilters: () => [],
      });
      const probeCtes = await makeCtes(DB, probe.state.dependencies);
      const probeBindings = queryParameters(query, probe.state.namedParameters);
      const probeStatement = DB.prepare(
        `${probeCtes} ${rewriteSqlFunctions(defaultConstructQuery(probeState, probe.state, probe.sqlPieces))}`,
      );
      const probeResult = probeBindings.length
        ? await probeStatement
            .bind(...(probeBindings as never[]))
            .all<Record<string, unknown>>()
        : await probeStatement.all<Record<string, unknown>>();
      if (probeResult.results.length > 0) {
        throw new Error(
          'AQL regular-expression filters need a narrower query (over 50000 candidates)',
        );
      }
      return matches;
    }
  }
}

function appendWhere(where: string, condition: string): string {
  return where ? `${where} AND ${condition}` : `WHERE ${condition}`;
}

function isHappyGroupedQuery(filters: unknown[]): boolean {
  function isUnhappy(value: unknown): boolean {
    if (Array.isArray(value)) return value.length > 0;
    if (!value || typeof value !== 'object') return true;
    return Object.entries(value as QueryRecord).some(([key, child]) => {
      if (key === '$or' || key === '$and') {
        return child != null && isUnhappy(child);
      }
      return !key.startsWith('account') && key !== 'date';
    });
  }
  return !filters.some(isUnhappy);
}

async function executeGroupedTransactions(
  DB: D1Database,
  query: QueryRecord,
  queryState: QueryRecord,
  executionState: QueryRecord,
  regexIds: string[] | undefined,
  quoteLiterals: Map<string, string>,
): Promise<AqlOutputRow[]> {
  const groupQueryState = {
    ...executionState,
    selectExpressions: ['id'],
    groupExpressions: [],
    limit: query.limit ?? null,
    offset: query.offset ?? null,
  };
  const groupCompiled = compileQuery(groupQueryState, aqlSchema, {
    tableViews: name => `aql_${name}`,
    tableFilters: () => [],
  });
  const groupPieces = groupCompiled.sqlPieces;
  const table = groupPieces.from;
  if (regexIds) {
    const idFilter = `${table}.id IN (SELECT id FROM aql_regex_ids)`;
    groupPieces.where = groupPieces.where
      ? `${groupPieces.where} AND ${idFilter}`
      : `WHERE ${idFilter}`;
  }
  const withDead = query.withDead === true;
  const alive = withDead ? '' : ` AND ${table}.tombstone = 0`;
  const pagination = `${groupPieces.limit == null ? (groupPieces.offset == null ? '' : 'LIMIT -1') : `LIMIT ${groupPieces.limit}`} ${groupPieces.offset == null ? '' : `OFFSET ${groupPieces.offset}`}`;
  const dependencies = groupCompiled.state.dependencies;
  const ctes = await makeCtes(DB, dependencies, regexIds);
  const happy = isHappyGroupedQuery(
    Array.isArray(queryState.filterExpressions)
      ? queryState.filterExpressions
      : [],
  );
  const groupSql = happy
    ? `SELECT ${table}.id AS group_id FROM ${table} ${groupPieces.joins} ${appendWhere(groupPieces.where, `${table}.is_child = 0${alive}`)} ${groupPieces.orderBy} ${pagination}`
    : `SELECT group_id, matched FROM (SELECT group_id, GROUP_CONCAT(id) AS matched FROM (SELECT ${table}.id, IFNULL(${table}.parent_id, ${table}.id) AS group_id FROM ${table} LEFT JOIN ${table} _t2 ON ${table}.is_child = 1 AND _t2.id = ${table}.parent_id ${groupPieces.joins} ${appendWhere(groupPieces.where, `${table}.tombstone = 0 AND IFNULL(_t2.tombstone, 0) = 0`)} ) GROUP BY group_id) LEFT JOIN ${table} ON ${table}.id = group_id ${groupPieces.joins} ${groupPieces.orderBy} ${pagination}`;
  const groupBindings = [
    ...(regexIds ? [JSON.stringify(regexIds)] : []),
    ...queryParameters(query, groupCompiled.state.namedParameters),
  ];
  const groupResult = await DB.prepare(
    `${ctes} ${restoreAqlLiterals(groupSql, quoteLiterals)}`,
  )
    .bind(...(groupBindings as never[]))
    .all<Record<string, unknown>>();
  const groupRows = groupResult.results;
  if (groupRows.length === 0) return [];
  const groupIds = groupRows
    .map(row => row.group_id)
    .filter((id): id is string => typeof id === 'string');
  const matched = happy
    ? null
    : new Set(
        groupRows.flatMap(row =>
          typeof row.matched === 'string' ? row.matched.split(',') : [],
        ),
      );
  const finalQueryState = {
    ...executionState,
    filterExpressions: [],
    groupExpressions: [],
    limit: null,
    offset: null,
  };
  const finalCompiled = compileQuery(finalQueryState, aqlSchema, {
    tableViews: name => `aql_${name}`,
    tableFilters: () => [],
  });
  const finalPieces = finalCompiled.sqlPieces;
  const finalTable = finalPieces.from;
  const finalDependencies = [
    ...new Set([...dependencies, ...finalCompiled.state.dependencies]),
  ];
  const finalCtes = await makeCtes(DB, finalDependencies, groupIds);
  const finalSql = `SELECT ${finalPieces.select}, ${finalTable}.parent_id AS _parent_id FROM ${finalTable} ${finalPieces.joins} WHERE IFNULL(${finalTable}.parent_id, ${finalTable}.id) IN (SELECT id FROM aql_regex_ids)${alive} ${finalPieces.orderBy}`;
  const finalBindings = [
    JSON.stringify(groupIds),
    ...queryParameters(query, finalCompiled.state.namedParameters),
  ];
  const result = await DB.prepare(
    `${finalCtes} ${restoreAqlLiterals(finalSql, quoteLiterals)}`,
  )
    .bind(...(finalBindings as never[]))
    .all<Record<string, unknown>>();
  const rows = convertRows(result.results, finalCompiled.state.outputTypes);
  const parents: AqlOutputRow[] = [];
  const children = new Map<string, AqlOutputRow[]>();
  for (const row of rows) {
    const parentId = row._parent_id;
    delete row._parent_id;
    if (matched && typeof row.id === 'string' && !matched.has(row.id)) {
      row._unmatched = true;
    }
    if (parentId == null) {
      if (Array.isArray(row.subtransactions)) delete row.subtransactions;
      parents.push(row);
    } else if (typeof parentId === 'string') {
      const group = children.get(parentId) ?? [];
      group.push(row);
      children.set(parentId, group);
    }
  }
  return parents.map(parent => ({
    ...parent,
    subtransactions: children.get(String(parent.id)) ?? [],
  }));
}

export async function executeAqlQuery(
  DB: D1Database,
  query: QueryRecord,
): Promise<{ data: AqlOutputValue | AqlOutputRow[]; dependencies: string[] }> {
  validateQuery(query);
  const table = query.table as AqlTableName;
  const tableOptions =
    query.tableOptions && typeof query.tableOptions === 'object'
      ? (query.tableOptions as QueryRecord)
      : {};
  const splitMode = tableOptions.splits ?? 'inline';
  if (
    table === 'category_groups' &&
    tableOptions.categories != null &&
    tableOptions.categories !== 'all' &&
    tableOptions.categories !== 'none'
  ) {
    throw new Error(
      `Invalid AQL category option: ${String(tableOptions.categories)}`,
    );
  }
  if (
    table === 'transactions' &&
    !['all', 'inline', 'none', 'grouped'].includes(String(splitMode))
  ) {
    throw new Error(`Invalid AQL transaction split mode: ${String(splitMode)}`);
  }
  const filters = Array.isArray(query.filterExpressions)
    ? query.filterExpressions
    : [];
  const aggregateQuery = isAggregateQuery({
    ...query,
    selectExpressions: Array.isArray(query.selectExpressions)
      ? query.selectExpressions
      : [],
    groupExpressions: Array.isArray(query.groupExpressions)
      ? query.groupExpressions
      : [],
  });
  const splitFilters =
    table === 'transactions'
      ? splitMode === 'none'
        ? [{ parent_id: null }]
        : splitMode === 'inline' || (splitMode === 'grouped' && aggregateQuery)
          ? [{ is_parent: false }]
          : []
      : [];
  const quoteLiterals = new Map<string, string>();
  const queryState = customizeAqlQuery({
    ...query,
    table,
    filterExpressions: [...filters, ...splitFilters].map(expandOneofFilters),
    selectExpressions: quoteAqlExpressionStrings(
      Array.isArray(query.selectExpressions) ? query.selectExpressions : [],
      quoteLiterals,
    ),
    groupExpressions: quoteAqlExpressionStrings(
      Array.isArray(query.groupExpressions) ? query.groupExpressions : [],
      quoteLiterals,
    ),
    orderExpressions: quoteAqlExpressionStrings(
      Array.isArray(query.orderExpressions) ? query.orderExpressions : [],
      quoteLiterals,
    ),
  });
  const originalFilters = queryState.filterExpressions as unknown[];
  const params =
    query.params && typeof query.params === 'object'
      ? (query.params as QueryRecord)
      : {};
  const boundFilters = originalFilters.map(filter =>
    bindAqlFilterValues(filter, params),
  );
  const queryWithParams = {
    ...query,
    params: {
      ...params,
      ...Object.assign({}, ...boundFilters.map(item => item.params)),
    },
  };
  const executionState = {
    ...queryState,
    params: queryWithParams.params,
    filterExpressions: boundFilters.map(item => item.value),
  };
  const regexFilters = hasRegexFilter(originalFilters);
  const regexIds = regexFilters
    ? await collectRegexMatches(
        DB,
        queryWithParams,
        executionState,
        originalFilters,
      )
    : undefined;
  const finalExecutionState = regexFilters
    ? { ...executionState, filterExpressions: [] }
    : executionState;
  const { sqlPieces, state } = compileQuery(finalExecutionState, aqlSchema, {
    tableViews: name => `aql_${name}`,
    tableFilters: () => [],
  });
  if (regexIds) {
    const idFilter = `aql_${table}.id IN (SELECT id FROM aql_regex_ids)`;
    sqlPieces.where = sqlPieces.where
      ? `${sqlPieces.where} AND ${idFilter}`
      : `WHERE ${idFilter}`;
  }
  const bindings = [
    ...(regexIds ? [JSON.stringify(regexIds)] : []),
    ...queryParameters(queryWithParams, state.namedParameters),
  ];
  if (
    table === 'transactions' &&
    tableOptions.splits === 'grouped' &&
    !isAggregateQuery(executionState)
  ) {
    return {
      data: await executeGroupedTransactions(
        DB,
        queryWithParams,
        queryState,
        finalExecutionState,
        regexIds,
        quoteLiterals,
      ),
      dependencies: state.dependencies,
    };
  }
  const sql = restoreAqlLiterals(
    defaultConstructQuery(finalExecutionState, state, sqlPieces),
    quoteLiterals,
  );
  const ctes = await makeCtes(DB, state.dependencies, regexIds);
  const result = bindings.length
    ? await DB.prepare(`${ctes} ${rewriteSqlFunctions(sql)}`)
        .bind(...(bindings as never[]))
        .all<Record<string, unknown>>()
    : await DB.prepare(`${ctes} ${rewriteSqlFunctions(sql)}`).all<
        Record<string, unknown>
      >();
  const rows = convertRows(result.results, state.outputTypes);
  if (query.calculation) {
    return {
      data: rows.length ? (Object.values(rows[0])[0] ?? 0) : null,
      dependencies: state.dependencies,
    };
  }
  if (table === 'category_groups' && tableOptions.categories !== 'none') {
    const groups = rows;
    const ids = groups
      .map(group => group.id)
      .filter((id): id is string => typeof id === 'string');
    if (ids.length === 0) {
      return {
        data: groups.map(group => ({ ...group, categories: [] })),
        dependencies: state.dependencies,
      };
    }
    const categoryResult = await executeAqlQuery(DB, {
      table: 'categories',
      filterExpressions: [{ group: { $oneof: ids } }],
      selectExpressions: ['*'],
      orderExpressions: [],
      limit: null,
      offset: null,
      tableOptions: {},
      calculation: false,
      rawMode: query.rawMode,
      withDead: query.withDead,
      validateRefs: query.validateRefs,
    });
    const categories = Array.isArray(categoryResult.data)
      ? categoryResult.data
      : [];
    return {
      data: groups.map(group => ({
        ...group,
        categories: categories.filter(
          category =>
            category &&
            typeof category === 'object' &&
            'group' in category &&
            category.group === group.id,
        ),
      })),
      dependencies: [
        ...new Set([...state.dependencies, ...categoryResult.dependencies]),
      ],
    };
  }
  return { data: rows, dependencies: state.dependencies };
}
