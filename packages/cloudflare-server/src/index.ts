import { Schema } from 'effect';

import { handleAdminRequest } from '#server/auth/admin-api';
import { handleAccountRequest } from '#server/auth/auth';
import {
  authenticateHostedRequest,
  canAccessHostedBudget,
  jsonError,
} from '#server/auth/hosted-auth';
import { handleSecretsRequest } from '#server/auth/secrets-api';
import {
  ADDITIONAL_BUDGET_TABLES,
  D1BudgetRepository,
} from '#server/budget/budget-repository';
import type {
  BudgetEntityChanges,
  BudgetImportTable,
  BudgetSnapshot,
  TransactionChanges,
  TransactionPatch,
} from '#server/budget/budget-repository';
import { catchUpSchedules } from '#server/budget/schedule-post';
import { D1Repository } from '#server/d1-repository';
import { runD1Query } from '#server/effect-d1';
import { handleFilesRequest } from '#server/files/files-api';
import {
  HostedPayloadTooLarge,
  InvalidHostedRequest,
  RevisionConflict,
} from '#server/hosted-errors';
import { JsonObject } from '#server/hosted-schema';
import { loadRuntimeConfig, RuntimeConfigError } from '#server/ops/config';
import { handleCorsProxyRequest } from '#server/ops/cors-proxy';
import { runOperationalCleanup } from '#server/ops/maintenance';
import {
  BUILD_INFO,
  logFailure,
  logStructured,
  observeResponse,
  recordFailure,
  requestIdFor,
  routeMetricKey,
  runtimeMetrics,
} from '#server/ops/observability';
import { enforceRateLimit } from '#server/ops/rate-limit';
import { applySecurityHeaders } from '#server/ops/security-headers';
import { handleSyncProtocol } from '#server/sync/sync-api';

const CLOUDFLARE_HEALTH_HEADER = 'X-Actual-Cloudflare';
const isRequestObject = Schema.is(JsonObject);
const isImportId = Schema.is(Schema.NonEmptyString);
const isSnapshotKey = Schema.is(
  Schema.String.pipe(
    Schema.startsWith('budgets/hosted-budget/snapshots/'),
    Schema.maxLength(512),
  ),
);

export { SyncGroup } from '#server/sync/sync-group';
export { D1BudgetRepository } from '#server/budget/budget-repository';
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
} from '#server/budget/budget-repository';

export type Env = {
  DB: D1Database;
  SNAPSHOTS?: R2Bucket;
  ENVIRONMENT?: string;
  SESSION_SIGNING_KEY?: string;
  SESSION_TTL_SECONDS?: string | number;
  SINGLE_USER_TOKEN?: string;
  DISABLE_LEGACY_SINGLE_USER_TOKEN?: string;
  GITHUB_TOKEN?: string;
  LOG_REQUESTS?: string;
  CORS_PROXY_ENABLED?: string;
  CORS_PROXY_ALLOWED_ORIGINS?: string;
  CORS_PROXY_ALLOWLIST_URL?: string;
  CORS_PROXY_ALLOWLIST_TTL_SECONDS?: string | number;
  FILES?: R2Bucket;
  FILE_UPLOAD_LIMIT_BYTES?: string | number;
  SNAPSHOT_RETENTION_DAYS?: string | number;
  SNAPSHOT_ORPHAN_GRACE_MS?: string | number;
  SYNC_GROUPS?: DurableObjectNamespace;
  SECRET_ENCRYPTION_KEY?: string;
  SECRET_ENCRYPTION_KEYS?: string;
  SECRET_KEY_VERSION?: string | number;
};

async function handleRequest(
  request: Request,
  env: Env,
  pathname: string,
  browserRegister: boolean,
  requestId: string,
): Promise<Response> {
  if (pathname !== '/health') {
    if (pathname.startsWith('/account/')) {
      return handleAccountRequest(request, env, pathname);
    }
    if (pathname.startsWith('/admin')) {
      const response = await handleAdminRequest(request, env, pathname);
      return response ?? new Response('Not found', { status: 404 });
    }
    if (pathname === '/secret' || pathname.startsWith('/secret/')) {
      return handleSecretsRequest(request, env, pathname);
    }
    if (pathname.startsWith('/cors-proxy')) {
      return handleCorsProxyRequest(request, env, pathname);
    }
    if (pathname === '/list-user-files') {
      const response = await handleFilesRequest(request, env, pathname);
      return response ?? new Response('Not found', { status: 404 });
    }
    if (pathname === '/sync') {
      const response = await handleSyncProtocol(request, env, pathname);
      return response ?? new Response('Not found', { status: 404 });
    }
    if (pathname.startsWith('/sync/')) {
      const response = await handleFilesRequest(request, env, pathname);
      if (response !== null) return response;
      return new Response('Not found', { status: 404 });
    }
    if (pathname.startsWith('/budget/')) {
      return handleBudgetRequest(
        request,
        env,
        pathname,
        browserRegister,
        requestId,
      );
    }
    if (pathname === '/mode') return handleMode(env);
    if (pathname === '/info') return handleInfo();
    if (pathname === '/metrics') return handleMetrics();
    return new Response('Not found', { status: 404 });
  }

  try {
    await runD1Query(env.DB, 'SELECT 1');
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

function handleMode(env: Env): Response {
  const mode = env.ENVIRONMENT === 'production' ? 'production' : 'development';
  return new Response(mode, {
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

function handleInfo(): Response {
  return Response.json(
    { build: BUILD_INFO },
    { headers: { 'Cache-Control': 'private, no-store' } },
  );
}

function handleMetrics(): Response {
  return Response.json(runtimeMetrics(), {
    headers: { 'Cache-Control': 'private, no-store' },
  });
}

async function handleBudgetRequest(
  request: Request,
  env: Env,
  pathname: string,
  browserRegister: boolean,
  requestId: string,
): Promise<Response> {
  const auth = await authenticateHostedRequest(request, env);
  if (auth instanceof Response) return auth;
  const repository = new D1BudgetRepository(env.DB);
  if (
    auth.kind === 'user' &&
    !(await canAccessHostedBudget(new D1Repository(env.DB), auth))
  ) {
    return jsonError(403, 'forbidden', 'file-access-not-allowed');
  }
  const rateLimited = await rateLimitBudgetRequest(request, env, pathname);
  if (rateLimited !== null) return rateLimited;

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

    if (request.method === 'GET' && pathname === '/budget/snapshot/list') {
      return Response.json({ snapshots: await repository.listSnapshots() });
    }

    if (request.method === 'POST' && pathname === '/budget/snapshot/export') {
      if (!env.SNAPSHOTS) {
        return Response.json(
          { error: 'snapshot storage is not configured' },
          { status: 503 },
        );
      }
      const snapshot = await repository.getSnapshot();
      const body = JSON.stringify(snapshot);
      const checksum = await sha256(body);
      const key = `budgets/hosted-budget/snapshots/${Date.now()}-${crypto.randomUUID()}.json`;
      await env.SNAPSHOTS.put(key, body, {
        httpMetadata: { contentType: 'application/json' },
        customMetadata: { checksum },
      });
      const revision = await repository.recordSnapshot(key, checksum);
      return Response.json({ key, checksum, revision });
    }

    if (request.method === 'POST' && pathname === '/budget/snapshot/restore') {
      if (!env.SNAPSHOTS) {
        return Response.json(
          { error: 'snapshot storage is not configured' },
          { status: 503 },
        );
      }
      const { key } = parseSnapshotRestoreRequest(await request.json());
      const object = await env.SNAPSHOTS.get(key);
      if (!object) {
        return Response.json({ error: 'snapshot not found' }, { status: 404 });
      }
      const body = await object.text();
      const checksum = await sha256(body);
      if (object.customMetadata?.checksum !== checksum) {
        throw new Error('Import snapshot checksum verification failed');
      }
      const snapshot = parseSnapshot(JSON.parse(body));
      return Response.json({
        restored: true,
        counts: await repository.replaceSnapshot(crypto.randomUUID(), snapshot),
      });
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
      return Response.json({
        committed: true,
        counts,
        revision: await repository.getRevision(),
      });
    }

    if (
      request.method === 'POST' &&
      pathname === '/budget/import/tables/commit'
    ) {
      const { importId, tables, revision } = parseTableImportCommitRequest(
        await request.json(),
      );
      return Response.json({
        committed: true,
        ...(await repository.commitTableImport(importId, tables, revision)),
      });
    }

    const transactionId =
      request.method === 'PATCH' ? transactionPath(pathname) : null;
    if (request.method === 'PATCH' && transactionId !== null) {
      const patch = parseTransactionPatch(await request.json());
      return Response.json({
        transaction: await repository.updateTransaction(transactionId, patch),
        revision: await repository.getRevision(),
      });
    }

    if (
      request.method === 'POST' &&
      pathname === '/budget/transactions/batch'
    ) {
      const changes = parseTransactionChanges(await request.json());
      const applied = await repository.applyTransactionChanges(
        changes,
        browserRegister,
      );
      return Response.json({
        applied,
        revision: await repository.getRevision(),
      });
    }

    if (request.method === 'POST' && pathname === '/budget/entities/batch') {
      const changes = parseEntityChanges(await request.json());
      const applied = await repository.applyEntityChanges(changes);
      return Response.json({
        applied,
        revision: await repository.getRevision(),
      });
    }
  } catch (error) {
    if (error instanceof HostedPayloadTooLarge) {
      recordFailure('budget_payload_too_large');
      return Response.json({ error: error.message }, { status: 413 });
    }
    if (error instanceof InvalidHostedRequest) {
      return Response.json({ error: error.message }, { status: 400 });
    }
    if (error instanceof RevisionConflict) {
      recordFailure('revision_conflict');
      return Response.json({ error: error.message }, { status: 409 });
    }
    if (error instanceof Error && error.message.startsWith('Transaction')) {
      return Response.json({ error: error.message }, { status: 400 });
    }
    if (error instanceof Error && error.message.startsWith('Entity')) {
      return Response.json({ error: error.message }, { status: 400 });
    }
    if (error instanceof Error && error.message.startsWith('Revision')) {
      return Response.json({ error: error.message }, { status: 409 });
    }
    if (error instanceof Error && error.message.startsWith('Import')) {
      recordFailure('import_failure');
      return Response.json({ error: error.message }, { status: 400 });
    }
    if (
      error instanceof Error &&
      /^(Transfer|Account|Category|Payee|Move|Cannot|Destination|Unsupported|Invalid)\b/.test(
        error.message,
      )
    ) {
      return Response.json({ error: error.message }, { status: 400 });
    }
    if (error instanceof Error && error.message.includes('must be')) {
      return Response.json({ error: error.message }, { status: 400 });
    }
    // Do not log database errors or request data; they can contain budget data.
    logFailure({
      requestId,
      route: '/budget',
      kind: 'budget_request_failure',
      status: 500,
    });
    return Response.json(
      { error: 'budget request failed', requestId },
      { status: 500 },
    );
  }

  return new Response('Not found', { status: 404 });
}

async function rateLimitBudgetRequest(
  request: Request,
  env: Env,
  pathname: string,
): Promise<Response | null> {
  if (
    pathname === '/budget/import' ||
    pathname === '/budget/import/commit' ||
    pathname === '/budget/import/tables/commit' ||
    pathname === '/budget/snapshot/restore'
  ) {
    return enforceRateLimit(env.DB, request, 'import', 60, 60);
  }
  if (pathname === '/budget/snapshot/export') {
    return enforceRateLimit(env.DB, request, 'snapshot', 60, 60);
  }
  if (
    request.method === 'PATCH' ||
    pathname === '/budget/transactions/batch' ||
    pathname === '/budget/entities/batch'
  ) {
    return enforceRateLimit(env.DB, request, 'mutation', 600, 60);
  }
  return null;
}

function parseTransactionChanges(value: unknown): TransactionChanges {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Transaction changes must be an object');
  }
  const changes = value as TransactionChanges;
  if (
    changes.revision !== undefined &&
    (!Number.isSafeInteger(changes.revision) || changes.revision < 0)
  ) {
    throw new Error('Revision must be a non-negative integer');
  }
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
  if (
    changes.revision !== undefined &&
    (!Number.isSafeInteger(changes.revision) || changes.revision < 0)
  ) {
    throw new Error('Revision must be a non-negative integer');
  }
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
  const operations = [
    changes.accountMoves,
    changes.categoryMoves,
    changes.categoryGroupMoves,
    changes.payeeMerges,
    changes.accountCloses,
  ];
  if (
    operations.some(
      operation => operation !== undefined && !Array.isArray(operation),
    )
  ) {
    throw new Error('Entity operations must be arrays');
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
      (changes.payeeMerges?.length ?? 0) +
      (changes.accountCloses?.length ?? 0),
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
  if (!isRequestObject(value)) {
    throw new InvalidHostedRequest({
      message: 'Import request must be an object',
    });
  }
  if (!isImportId(value.importId)) {
    throw new InvalidHostedRequest({ message: 'Import id is required' });
  }
  return { importId: value.importId };
}

function parseTableImportCommitRequest(value: unknown): {
  importId: string;
  tables: BudgetImportTable[];
  revision?: number;
} {
  if (!isRequestObject(value)) {
    throw new InvalidHostedRequest({
      message: 'Import request must be an object',
    });
  }
  if (!isImportId(value.importId)) {
    throw new InvalidHostedRequest({ message: 'Import id is required' });
  }
  const supported = new Set<BudgetImportTable>([
    'accounts',
    'category-groups',
    'categories',
    'payees',
    'transactions',
    ...ADDITIONAL_BUDGET_TABLES,
  ]);
  if (
    !Array.isArray(value.tables) ||
    value.tables.length === 0 ||
    value.tables.some(
      table =>
        typeof table !== 'string' || !supported.has(table as BudgetImportTable),
    )
  ) {
    throw new InvalidHostedRequest({
      message: 'Import table list is invalid',
    });
  }
  if (
    value.revision !== undefined &&
    (typeof value.revision !== 'number' ||
      !Number.isSafeInteger(value.revision) ||
      value.revision < 0)
  ) {
    throw new InvalidHostedRequest({
      message: 'Revision must be a non-negative integer',
    });
  }
  return {
    importId: value.importId,
    tables: value.tables as BudgetImportTable[],
    revision: value.revision as number | undefined,
  };
}

function parseSnapshotRestoreRequest(value: unknown): { key: string } {
  if (!isRequestObject(value)) {
    throw new InvalidHostedRequest({
      message: 'Import snapshot request must be an object',
    });
  }
  if (!isSnapshotKey(value.key)) {
    throw new InvalidHostedRequest({
      message: 'Import snapshot key is invalid',
    });
  }
  return { key: value.key };
}

function parseSnapshot(value: unknown): BudgetSnapshot {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Import snapshot must be an object');
  }
  const snapshot = value as Record<string, unknown>;
  if (
    !Array.isArray(snapshot.accounts) ||
    !Array.isArray(snapshot.categoryGroups) ||
    !Array.isArray(snapshot.categories) ||
    !Array.isArray(snapshot.payees) ||
    !Array.isArray(snapshot.transactions) ||
    snapshot.tables === null ||
    typeof snapshot.tables !== 'object' ||
    Array.isArray(snapshot.tables)
  ) {
    throw new Error('Import snapshot shape is invalid');
  }
  // SAFETY: the shape checks above reject non-object records before the
  // repository validates every imported row and relationship.
  return snapshot as unknown as BudgetSnapshot;
}

async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(value),
  );
  return Array.from(new Uint8Array(digest), byte =>
    byte.toString(16).padStart(2, '0'),
  ).join('');
}

function transactionPath(pathname: string): string | null {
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

export async function serveHostedApi(
  request: Request,
  env: Partial<Env>,
  pathname?: string,
  browserRegister = false,
): Promise<Response> {
  const requestId = requestIdFor(request);
  const startedAt = Date.now();
  const routePath = pathname ?? new URL(request.url).pathname;
  const metricRoute = routeMetricKey(routePath);
  let response: Response;
  try {
    const { DB } = env;
    if (!DB) throw new Error('Missing D1 binding');
    const config = loadRuntimeConfig(env);
    response = applySecurityHeaders(
      await handleRequest(
        request,
        { ...env, DB },
        routePath,
        browserRegister,
        requestId,
      ),
      config,
    );
  } catch (error) {
    if (error instanceof RuntimeConfigError) {
      recordFailure('runtime_configuration_error');
      logStructured('error', 'hosted_api_misconfigured', {
        requestId,
        route: metricRoute,
      });
      response = applySecurityHeaders(
        Response.json({ status: 'misconfigured' }, { status: 503 }),
        { isProduction: env.ENVIRONMENT === 'production' },
      );
    } else {
      logFailure({
        requestId,
        route: metricRoute,
        kind: 'unhandled_request_error',
        status: 500,
      });
      response = applySecurityHeaders(
        Response.json(
          { status: 'error', reason: 'internal-error', requestId },
          { status: 500 },
        ),
        { isProduction: env.ENVIRONMENT === 'production' },
      );
    }
  }
  return observeResponse({
    request,
    requestId,
    route: metricRoute,
    response,
    startedAt,
    logRequests:
      env.ENVIRONMENT === 'production' || env.LOG_REQUESTS === 'true',
  });
}

// Workers modules require a default export for their request handler.
// oxlint-disable-next-line import/no-default-export
export default {
  fetch(request, env) {
    return serveHostedApi(request, env);
  },
  async scheduled(controller, env) {
    await runOperationalCleanup(env);
    await catchUpSchedules(env.DB, new Date(controller.scheduledTime));
  },
} satisfies ExportedHandler<Env>;
