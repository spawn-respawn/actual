import {
  ADDITIONAL_BUDGET_TABLES,
  D1BudgetRepository,
} from './budget-repository';
import type {
  BudgetEntityChanges,
  BudgetImportTable,
  TransactionChanges,
  TransactionPatch,
} from './budget-repository';
import { loadRuntimeConfig } from './config';
import { applySecurityHeaders } from './security-headers';

const CLOUDFLARE_HEALTH_HEADER = 'X-Actual-Cloudflare';

export { D1BudgetRepository } from './budget-repository';
export type {
  BudgetAccountImport,
  BudgetCategoryGroupImport,
  BudgetCategoryImport,
  BudgetPayeeImport,
  BudgetImportCounts,
  BudgetImportTable,
  BudgetTransaction,
  BudgetTransactionImport,
  BudgetSnapshot,
  BudgetEntityChanges,
  TransactionUpdate,
  TransactionPatch,
  TransactionChanges,
} from './budget-repository';

export type Env = {
  ASSETS?: Fetcher;
  DB: D1Database;
  ENVIRONMENT?: string;
  SESSION_SIGNING_KEY?: string;
  SINGLE_USER_TOKEN?: string;
};

async function handleRequest(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);

  if (url.pathname !== '/health') {
    if (url.pathname.startsWith('/budget')) {
      return handleBudgetRequest(request, env);
    }
    if (env.ASSETS) {
      return env.ASSETS.fetch(request);
    }
    return new Response('Not found', { status: 404 });
  }

  try {
    await env.DB.prepare('SELECT 1').first();
  } catch {
    return Response.json(
      { status: 'unhealthy' },
      {
        status: 503,
        headers: { [CLOUDFLARE_HEALTH_HEADER]: 'true' },
      },
    );
  }

  return Response.json(
    { status: 'ok' },
    { headers: { [CLOUDFLARE_HEALTH_HEADER]: 'true' } },
  );
}

async function handleBudgetRequest(
  request: Request,
  env: Env,
): Promise<Response> {
  const pathname = new URL(request.url).pathname;
  if (!env.SINGLE_USER_TOKEN) {
    return Response.json(
      { error: 'server is not configured' },
      { status: 503 },
    );
  }
  if (
    request.headers.get('Authorization') !==
      `Bearer ${env.SINGLE_USER_TOKEN}` &&
    request.headers.get('X-ACTUAL-TOKEN') !== env.SINGLE_USER_TOKEN
  ) {
    return Response.json({ error: 'unauthorized' }, { status: 401 });
  }

  const repository = new D1BudgetRepository(env.DB);

  try {
    if (request.method === 'GET' && pathname === '/budget/transactions') {
      const limit = Number(new URL(request.url).searchParams.get('limit'));
      return Response.json({
        transactions: await repository.listTransactions(limit),
      });
    }

    if (request.method === 'GET' && pathname === '/budget/snapshot') {
      return Response.json(await repository.getSnapshot());
    }

    if (request.method === 'POST' && pathname === '/budget/import') {
      const { importId, table, rows, replace } = parseImportRequest(
        await request.json(),
      );
      return Response.json({
        imported: await repository.importRows(importId, table, rows, replace),
      });
    }

    if (request.method === 'POST' && pathname === '/budget/import/commit') {
      const { importId } = parseImportCommitRequest(await request.json());
      const counts = await repository.commitImport(importId);
      return Response.json({ committed: true, counts });
    }

    const transactionId = transactionPath(request);
    if (request.method === 'PATCH' && transactionId !== null) {
      const patch = parseTransactionPatch(await request.json());
      return Response.json({
        transaction: await repository.updateTransaction(transactionId, patch),
      });
    }

    if (
      request.method === 'POST' &&
      pathname === '/budget/transactions/batch'
    ) {
      const changes = parseTransactionChanges(await request.json());
      return Response.json({
        applied: await repository.applyTransactionChanges(changes),
      });
    }

    if (request.method === 'POST' && pathname === '/budget/entities/batch') {
      const changes = parseEntityChanges(await request.json());
      return Response.json({
        applied: await repository.applyEntityChanges(changes),
      });
    }
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('Transaction')) {
      return Response.json({ error: error.message }, { status: 400 });
    }
    if (error instanceof Error && error.message.startsWith('Import')) {
      return Response.json({ error: error.message }, { status: 400 });
    }
    if (error instanceof Error && error.message.includes('must be')) {
      return Response.json({ error: error.message }, { status: 400 });
    }
    return Response.json({ error: 'budget request failed' }, { status: 500 });
  }

  return new Response('Not found', { status: 404 });
}

function parseTransactionChanges(value: unknown): TransactionChanges {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Transaction changes must be an object');
  }
  const changes = value as TransactionChanges;
  for (const key of ['added', 'updated', 'deleted'] as const) {
    if (changes[key] !== undefined && !Array.isArray(changes[key])) {
      throw new Error(`Transaction ${key} changes must be an array`);
    }
  }
  const totalChanges =
    (changes.added?.length ?? 0) +
    (changes.updated?.length ?? 0) +
    (changes.deleted?.length ?? 0);
  if (totalChanges > 90) {
    throw new Error('Transaction batches must contain 90 changes or fewer');
  }
  return changes;
}

function parseEntityChanges(value: unknown): BudgetEntityChanges {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Entity changes must be an object');
  }
  const changes = value as BudgetEntityChanges;
  const collections = [
    changes.accounts,
    changes.categoryGroups,
    changes.categories,
    changes.payees,
  ];
  for (const collection of collections) {
    if (collection === undefined) continue;
    for (const key of ['added', 'updated', 'deleted'] as const) {
      if (collection[key] !== undefined && !Array.isArray(collection[key])) {
        throw new Error('Entity changes must contain arrays');
      }
    }
  }
  const operationCount = collections.reduce(
    (count, collection) =>
      count +
      (collection?.added?.length ?? 0) +
      (collection?.updated?.length ?? 0) +
      (collection?.deleted?.length ?? 0),
    (changes.accountMoves?.length ?? 0) +
      (changes.categoryMoves?.length ?? 0) +
      (changes.categoryGroupMoves?.length ?? 0) +
      (changes.payeeMerges?.length ?? 0),
  );
  if (operationCount > 90) {
    throw new Error('Entity batches must contain 90 changes or fewer');
  }
  return changes;
}

function parseImportRequest(value: unknown): {
  importId: string;
  table: BudgetImportTable;
  rows: Parameters<D1BudgetRepository['importRows']>[2];
  replace: boolean;
} {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Import request must be an object');
  }

  const request = value as {
    importId?: unknown;
    table?: unknown;
    rows?: unknown;
    replace?: unknown;
  };
  if (typeof request.importId !== 'string' || request.importId.length < 1) {
    throw new Error('Import id is required');
  }
  const tables: BudgetImportTable[] = [
    'accounts',
    'category-groups',
    'categories',
    'payees',
    'transactions',
    ...ADDITIONAL_BUDGET_TABLES,
  ];
  if (!tables.includes(request.table as BudgetImportTable)) {
    throw new Error('Import table is not supported');
  }
  if (!Array.isArray(request.rows)) {
    throw new Error('Import rows must be an array');
  }
  if (request.rows.length > 90) {
    throw new Error('Import batches must contain 90 rows or fewer');
  }

  return {
    importId: request.importId,
    table: request.table as BudgetImportTable,
    rows: request.rows as Parameters<D1BudgetRepository['importRows']>[2],
    replace: request.replace === true,
  };
}

function parseImportCommitRequest(value: unknown): { importId: string } {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Import request must be an object');
  }
  const importId = (value as { importId?: unknown }).importId;
  if (typeof importId !== 'string' || importId.length < 1) {
    throw new Error('Import id is required');
  }
  return { importId };
}

function transactionPath(request: Request): string | null {
  const pathname = new URL(request.url).pathname;
  const prefix = '/budget/transactions/';
  return pathname.startsWith(prefix) && pathname.length > prefix.length
    ? decodeURIComponent(pathname.slice(prefix.length))
    : null;
}

function parseTransactionPatch(value: unknown): TransactionPatch {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Transaction update must be an object');
  }

  const allowed = new Set([
    'accountId',
    'payeeId',
    'categoryId',
    'amount',
    'description',
    'notes',
    'date',
    'tombstone',
  ]);
  for (const property of Object.keys(value)) {
    if (!allowed.has(property)) {
      throw new Error(`Unsupported transaction field: ${property}`);
    }
  }
  return value as TransactionPatch;
}

// Workers modules require a default export for their request handler.
// oxlint-disable-next-line import/no-default-export
export default {
  async fetch(request, env): Promise<Response> {
    try {
      const config = loadRuntimeConfig(env);
      return applySecurityHeaders(await handleRequest(request, env), config);
    } catch {
      return applySecurityHeaders(
        Response.json({ status: 'misconfigured' }, { status: 503 }),
        { isProduction: env.ENVIRONMENT === 'production' },
      );
    }
  },
} satisfies ExportedHandler<Env>;
