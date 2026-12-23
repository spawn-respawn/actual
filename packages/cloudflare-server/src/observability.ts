import { Effect, Layer, Logger } from 'effect';

export const BUILD_INFO = {
  name: '@actual-app/cloudflare-server',
  description: 'Cloudflare-native Actual server',
  version: '0.0.1',
} as const;

const runtimeStartedAt = Date.now();
const loggerLayer = Layer.merge(
  Logger.json,
  Layer.scopedDiscard(Effect.annotateLogsScoped({ service: 'hosted-api' })),
);

type RouteMetrics = {
  requests: number;
  errors: number;
  durationMs: number;
  maxDurationMs: number;
};

type RuntimeMetrics = {
  requests: number;
  errors: number;
  byStatus: Record<string, number>;
  byRoute: Record<string, RouteMetrics>;
  failures: Record<string, number>;
};

const metrics: RuntimeMetrics = {
  requests: 0,
  errors: 0,
  byStatus: {},
  byRoute: {},
  failures: {},
};

export function requestIdFor(request: Request): string {
  const supplied = request.headers.get('x-request-id');
  if (
    supplied !== null &&
    supplied.length > 0 &&
    supplied.length <= 128 &&
    /^[A-Za-z0-9._-]+$/.test(supplied)
  ) {
    return supplied;
  }
  return crypto.randomUUID();
}

export function routeMetricKey(pathname: string): string {
  if (pathname.startsWith('/account/')) return '/account';
  if (pathname.startsWith('/budget/')) return '/budget';
  if (pathname.startsWith('/admin/')) return '/admin';
  if (pathname.startsWith('/secret/')) return '/secret';
  if (pathname.startsWith('/sync')) return '/sync';
  if (pathname === '/health') return '/health';
  if (pathname === '/mode') return '/mode';
  if (pathname === '/info') return '/info';
  if (pathname === '/metrics') return '/metrics';
  if (pathname === '/list-user-files') return '/list-user-files';
  if (pathname.startsWith('/cors-proxy')) return '/cors-proxy';
  return '/other';
}

export function recordRequest({
  route,
  status,
  durationMs,
}: {
  route: string;
  status: number;
  durationMs: number;
}): void {
  metrics.requests++;
  if (status >= 400) metrics.errors++;
  const statusKey = String(status);
  metrics.byStatus[statusKey] = (metrics.byStatus[statusKey] ?? 0) + 1;
  const routeMetrics =
    metrics.byRoute[route] ??
    (metrics.byRoute[route] = {
      requests: 0,
      errors: 0,
      durationMs: 0,
      maxDurationMs: 0,
    });
  routeMetrics.requests++;
  if (status >= 400) routeMetrics.errors++;
  routeMetrics.durationMs += durationMs;
  routeMetrics.maxDurationMs = Math.max(routeMetrics.maxDurationMs, durationMs);
}

export function recordFailure(kind: string): void {
  metrics.failures[kind] = (metrics.failures[kind] ?? 0) + 1;
}

export function runtimeMetrics(): {
  mem: Record<string, number>;
  uptime: number;
  runtime: string;
  requests: number;
  errors: number;
  byStatus: Record<string, number>;
  byRoute: Record<string, RouteMetrics>;
  failures: Record<string, number>;
} {
  return {
    // Workers isolates do not expose process memory; keep the Node metrics
    // shape for clients while exposing isolate counters alongside it.
    mem: {
      rss: 0,
      heapTotal: 0,
      heapUsed: 0,
      external: 0,
      arrayBuffers: 0,
    },
    uptime: Math.max(0, (Date.now() - runtimeStartedAt) / 1000),
    runtime: 'cloudflare-worker',
    requests: metrics.requests,
    errors: metrics.errors,
    byStatus: { ...metrics.byStatus },
    byRoute: Object.fromEntries(
      Object.entries(metrics.byRoute).map(([route, value]) => [
        route,
        { ...value },
      ]),
    ),
    failures: { ...metrics.failures },
  };
}

export function resetRuntimeMetricsForTests(): void {
  metrics.requests = 0;
  metrics.errors = 0;
  metrics.byStatus = {};
  metrics.byRoute = {};
  metrics.failures = {};
}

export function logStructured(
  level: 'info' | 'warning' | 'error',
  event: string,
  fields: Record<string, unknown>,
): void {
  const log =
    level === 'error'
      ? Effect.logError(event)
      : level === 'warning'
        ? Effect.logWarning(event)
        : Effect.logInfo(event);
  Effect.runSync(
    log.pipe(Effect.annotateLogs(fields), Effect.provide(loggerLayer)),
  );
}

export function observeResponse({
  request,
  requestId,
  route,
  response,
  startedAt,
  logRequests,
}: {
  request: Request;
  requestId: string;
  route: string;
  response: Response;
  startedAt: number;
  logRequests: boolean;
}): Response {
  const durationMs = Math.max(0, Date.now() - startedAt);
  const headers = new Headers(response.headers);
  headers.set('X-Request-Id', requestId);
  const observed = new Response(response.body, {
    headers,
    status: response.status,
    statusText: response.statusText,
  });
  recordRequest({ route, status: response.status, durationMs });
  if (logRequests || response.status >= 500) {
    logStructured(response.status >= 500 ? 'error' : 'info', 'http_request', {
      requestId,
      method: request.method,
      route,
      status: response.status,
      durationMs,
    });
  }
  return observed;
}

export function logFailure({
  requestId,
  route,
  kind,
  status,
}: {
  requestId: string;
  route: string;
  kind: string;
  status: number;
}): void {
  recordFailure(kind);
  logStructured('error', 'request_failure', {
    requestId,
    route,
    kind,
    status,
  });
}
