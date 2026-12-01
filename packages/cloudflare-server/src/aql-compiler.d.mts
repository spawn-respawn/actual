export type AqlCompilerState = {
  dependencies: string[];
  namedParameters: Array<{ paramName: string; paramType?: string }>;
  outputTypes: Map<string, string | number | null>;
  implicitTableName: string;
};

export type AqlSqlPieces = {
  select: string;
  from: string;
  joins: string;
  where: string;
  groupBy: string;
  orderBy: string;
  limit: number | null;
  offset: number | null;
};

export type AqlSchema = Record<string, Record<string, unknown>>;

export type AqlSchemaConfig = {
  tableViews?: (
    name: string,
    options: {
      withDead: boolean;
      isJoin: boolean;
      tableOptions: Record<string, unknown>;
    },
  ) => string;
  tableFilters?: (name: string) => unknown[];
  customizeQuery?: (
    queryState: Record<string, unknown>,
  ) => Record<string, unknown>;
};

export function compileQuery(
  queryState: Record<string, unknown>,
  schema: AqlSchema,
  schemaConfig?: AqlSchemaConfig,
): { sqlPieces: AqlSqlPieces; state: AqlCompilerState };

export function isAggregateQuery(queryState: Record<string, unknown>): boolean;

export function defaultConstructQuery(
  queryState: Record<string, unknown>,
  state: AqlCompilerState,
  sqlPieces: AqlSqlPieces,
): string;
