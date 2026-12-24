import { D1Repository } from '#server/d1-repository';
import { recordFailure } from '#server/ops/observability';

const PLUGIN_STORE_ALLOWLIST_URL =
  'https://raw.githubusercontent.com/actualbudget/plugin-store/refs/heads/main/plugins.json';
const DEFAULT_ALLOWLIST_TTL_MS = 5 * 60 * 1000;
const MAX_REDIRECTS = 4;
const CACHE_TTL_SECONDS = 300;
const encoder = new TextEncoder();

export type CorsProxyEnv = {
  DB?: D1Database;
  ENVIRONMENT?: string;
  SINGLE_USER_TOKEN?: string;
  DISABLE_LEGACY_SINGLE_USER_TOKEN?: string;
  GITHUB_TOKEN?: string;
  CORS_PROXY_ENABLED?: string;
  CORS_PROXY_ALLOWED_ORIGINS?: string;
  CORS_PROXY_ALLOWLIST_URL?: string;
  CORS_PROXY_ALLOWLIST_TTL_SECONDS?: string | number;
};

type AllowlistCache = {
  url: string;
  fetchedAt: number;
  repos: URL[];
};

let allowlistCache: AllowlistCache | null = null;
const cachedUrls = new Set<string>();

export async function clearCorsProxyCacheForTests(): Promise<void> {
  allowlistCache = null;
  const cache = cloudflareCache();
  if (cache !== null) {
    for (const url of cachedUrls) {
      try {
        await cache.delete(new Request(url, { method: 'GET' }));
      } catch {
        // Ignore cache cleanup failures in tests.
      }
    }
  }
  cachedUrls.clear();
}

export function corsProxyEnabled(env: CorsProxyEnv): boolean {
  return env.CORS_PROXY_ENABLED !== 'false';
}

export async function handleCorsProxyRequest(
  request: Request,
  env: CorsProxyEnv,
  _pathname: string,
  fetcher: typeof fetch = fetch,
): Promise<Response> {
  if (!corsProxyEnabled(env)) {
    return jsonResponse({ error: 'Not found' }, 404);
  }

  const origin = request.headers.get('origin');
  if (!originAllowed(request, env, origin)) {
    recordFailure('cors_proxy_origin_blocked');
    return jsonResponse({ error: 'Origin not allowed' }, 403, origin);
  }

  if (request.method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: corsHeaders(origin, {
        'Access-Control-Allow-Methods': 'GET,HEAD,OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, X-Actual-Token',
        'Access-Control-Max-Age': '600',
      }),
    });
  }

  const url = new URL(request.url);
  const body = await readOptionalJsonBody(request);
  const targetUrlString =
    url.searchParams.get('url') ??
    (typeof body?.url === 'string' ? body.url : null);
  if (!targetUrlString) {
    return jsonResponse({ error: 'Missing url parameter' }, 400, origin);
  }
  const authResult = await authorizeProxyRequest(request, env, body);
  if (authResult !== null) return authResult;

  const targetUrl = parseTargetUrl(targetUrlString);
  if (targetUrl === null) {
    return jsonResponse({ error: 'Invalid url parameter' }, 400, origin);
  }

  if (isBlockedHost(targetUrl.hostname)) {
    recordFailure('cors_proxy_private_host_blocked');
    return jsonResponse(
      {
        error: 'URL not allowed',
        message:
          'Only allowlisted plugin repositories are allowed (localhost only in development)',
      },
      403,
      origin,
    );
  }

  let allowlist: URL[];
  try {
    allowlist = await fetchAllowlist(env, fetcher);
  } catch {
    recordFailure('cors_proxy_allowlist_failure');
    return jsonResponse(
      { error: 'URL not allowed', message: 'Unable to verify allowlist' },
      403,
      origin,
    );
  }

  if (!isUrlAllowed(targetUrl, allowlist)) {
    recordFailure('cors_proxy_target_blocked');
    return jsonResponse(
      {
        error: 'URL not allowed',
        message:
          'Only allowlisted plugin repositories are allowed (localhost only in development)',
      },
      403,
      origin,
    );
  }

  const requestedMethod = body?.method === undefined ? 'GET' : body.method;
  if (typeof requestedMethod !== 'string') {
    return jsonResponse({ error: 'Invalid method parameter' }, 400, origin);
  }
  const method = requestedMethod.toUpperCase();
  if (method !== 'GET' && method !== 'HEAD') {
    return jsonResponse({ error: 'Method not allowed' }, 405, origin);
  }

  const customHeaders = parseCustomHeaders(body?.headers);
  if (customHeaders === null) {
    return jsonResponse({ error: 'Invalid headers parameter' }, 400, origin);
  }
  const requestHeaders = buildForwardHeaders(request, targetUrl, customHeaders);
  const githubToken = env.GITHUB_TOKEN;
  if (githubToken && isGitHubRequestTarget(targetUrl)) {
    requestHeaders.set('Authorization', `Bearer ${githubToken}`);
    requestHeaders.set('User-Agent', 'Actual-Budget-Plugin-System');
  }

  try {
    const cacheable =
      method === 'GET' && Object.keys(customHeaders).length === 0;
    const response = await fetchWithSafeRedirects(
      targetUrl,
      {
        method,
        headers: requestHeaders,
      },
      allowlist,
      fetcher,
      cacheable,
    );
    return await transformProxyResponse(response, origin, cacheable);
  } catch {
    recordFailure('cors_proxy_fetch_failure');
    return jsonResponse(
      { error: 'Error proxying request', details: 'request failed' },
      500,
      origin,
    );
  }
}

function parseTargetUrl(value: string): URL | null {
  try {
    const url = new URL(value);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    if (url.username || url.password) return null;
    return url;
  } catch {
    return null;
  }
}

function originAllowed(
  request: Request,
  env: CorsProxyEnv,
  origin: string | null,
): boolean {
  if (origin === null) return true;
  if (origin === 'null') return false;
  const requestOrigin = new URL(request.url).origin;
  if (origin === requestOrigin) return true;
  const configured = env.CORS_PROXY_ALLOWED_ORIGINS;
  if (!configured) return false;
  return configured
    .split(',')
    .map(value => value.trim().replace(/\/$/, ''))
    .filter(Boolean)
    .includes(origin.replace(/\/$/, ''));
}

async function authorizeProxyRequest(
  request: Request,
  env: CorsProxyEnv,
  body: Record<string, unknown> | null,
): Promise<Response | null> {
  const token = extractToken(request, body);
  if (token === null) {
    return jsonResponse(
      {
        status: 'error',
        reason: 'unauthorized',
        details: 'token-not-found',
      },
      401,
      request.headers.get('origin'),
    );
  }
  if (
    env.SINGLE_USER_TOKEN !== undefined &&
    token === env.SINGLE_USER_TOKEN &&
    env.DISABLE_LEGACY_SINGLE_USER_TOKEN !== 'true'
  ) {
    return null;
  }
  if (!env.DB) {
    return unauthorizedResponse(request);
  }
  const tokenHash = await sha256(token);
  try {
    const repository = new D1Repository(env.DB);
    const session = await repository.getSessionWithUser(tokenHash);
    if (session === null || !session.user.enabled) {
      return unauthorizedResponse(request);
    }
    if (session.expiresAt !== -1 && session.expiresAt * 1000 <= Date.now()) {
      return jsonResponse(
        { status: 'error', reason: 'token-expired' },
        401,
        request.headers.get('origin'),
      );
    }
    return null;
  } catch {
    return unauthorizedResponse(request);
  }
}

function unauthorizedResponse(request: Request): Response {
  recordFailure('cors_proxy_unauthorized');
  return jsonResponse(
    {
      status: 'error',
      reason: 'unauthorized',
      details: 'token-not-found',
    },
    401,
    request.headers.get('origin'),
  );
}

function extractToken(
  request: Request,
  body: Record<string, unknown> | null,
): string | null {
  const bodyToken = body?.token;
  if (typeof bodyToken === 'string' && bodyToken.length > 0) return bodyToken;
  const headerToken = request.headers.get('x-actual-token');
  if (headerToken) return headerToken;
  const authorization = request.headers.get('authorization');
  if (authorization?.startsWith('Bearer ')) {
    return authorization.slice('Bearer '.length);
  }
  return null;
}

async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(value));
  return Array.from(new Uint8Array(digest), byte =>
    byte.toString(16).padStart(2, '0'),
  ).join('');
}

async function readOptionalJsonBody(
  request: Request,
): Promise<Record<string, unknown> | null> {
  if (request.method === 'GET' || request.method === 'HEAD') {
    return null;
  }
  try {
    const text = await request.text();
    if (text.trim() === '') return null;
    const value: unknown = JSON.parse(text);
    return value !== null && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function parseCustomHeaders(value: unknown): Record<string, string> | null {
  if (value === undefined || value === null) return {};
  if (typeof value !== 'object' || Array.isArray(value)) return null;
  const headers: Record<string, string> = {};
  for (const [key, item] of Object.entries(value)) {
    if (typeof item !== 'string') return null;
    if (!/^[A-Za-z0-9!#$%&'*+\-.^_`|~]+$/.test(key)) return null;
    if (/[\r\n]/.test(item)) return null;
    headers[key] = item;
  }
  return headers;
}

function buildForwardHeaders(
  request: Request,
  targetUrl: URL,
  customHeaders: Record<string, string>,
): Headers {
  const headers = new Headers(request.headers);
  for (const key of [
    'x-actual-token',
    'content-length',
    'cookie',
    'cookie2',
    'host',
  ]) {
    headers.delete(key);
  }
  for (const [key, value] of Object.entries(customHeaders)) {
    headers.set(key, value);
  }
  for (const key of [
    'x-actual-token',
    'content-length',
    'cookie',
    'cookie2',
    'host',
  ]) {
    headers.delete(key);
  }
  headers.set('Host', targetUrl.host);
  return headers;
}

async function fetchAllowlist(
  env: CorsProxyEnv,
  fetcher: typeof fetch,
): Promise<URL[]> {
  const url = env.CORS_PROXY_ALLOWLIST_URL ?? PLUGIN_STORE_ALLOWLIST_URL;
  const rawTtl = env.CORS_PROXY_ALLOWLIST_TTL_SECONDS;
  const ttlSeconds =
    rawTtl === undefined ? DEFAULT_ALLOWLIST_TTL_MS / 1000 : Number(rawTtl);
  const ttlMs =
    Number.isFinite(ttlSeconds) && ttlSeconds >= 0
      ? ttlSeconds * 1000
      : DEFAULT_ALLOWLIST_TTL_MS;
  const now = Date.now();
  if (
    allowlistCache !== null &&
    allowlistCache.url === url &&
    now - allowlistCache.fetchedAt < ttlMs
  ) {
    return allowlistCache.repos;
  }
  const response = await fetcher(url, {
    cf: { cacheTtl: CACHE_TTL_SECONDS, cacheEverything: true },
  });
  if (!response.ok) {
    throw new Error(`Failed to fetch allowlist: ${response.status}`);
  }
  const data: unknown = await response.json();
  if (!Array.isArray(data)) throw new Error('Invalid plugin allowlist');
  const repos: URL[] = [];
  for (const entry of data) {
    if (
      entry === null ||
      typeof entry !== 'object' ||
      !('url' in entry) ||
      typeof entry.url !== 'string'
    ) {
      continue;
    }
    try {
      repos.push(new URL(entry.url));
    } catch {
      // Ignore invalid repository URLs in the external allowlist.
    }
  }
  allowlistCache = { url, fetchedAt: now, repos };
  return repos;
}

function isUrlAllowed(targetUrl: URL, allowlist: URL[]): boolean {
  if (isBlockedHost(targetUrl.hostname)) return false;
  const target = targetUrl.href;
  for (const repoUrl of allowlist) {
    const repo = new URL(repoUrl.href);
    const base = repo.href.replace(/\/$/, '');
    const [owner, repoName] = repo.pathname.split('/').filter(Boolean);
    if (!owner || !repoName) continue;
    if (target === repo.href || target.startsWith(`${base}/`)) return true;
    if (
      targetUrl.hostname === 'api.github.com' &&
      (targetUrl.pathname === `/repos/${owner}/${repoName}` ||
        targetUrl.pathname.startsWith(`/repos/${owner}/${repoName}/`))
    ) {
      return true;
    }
    if (
      targetUrl.hostname === 'raw.githubusercontent.com' &&
      targetUrl.pathname.startsWith(`/${owner}/${repoName}/`)
    ) {
      return true;
    }
    if (
      targetUrl.hostname === 'github.com' &&
      targetUrl.pathname.startsWith(`/${owner}/${repoName}/releases/`)
    ) {
      return true;
    }
  }
  return false;
}

function redirectAllowed(targetUrl: URL, allowlist: URL[]): boolean {
  if (isBlockedHost(targetUrl.hostname)) return false;
  if (isUrlAllowed(targetUrl, allowlist)) return true;
  return (
    targetUrl.hostname === 'objects.githubusercontent.com' ||
    targetUrl.hostname === 'release-assets.githubusercontent.com' ||
    targetUrl.hostname === 'github-releases.githubusercontent.com'
  );
}

async function fetchWithSafeRedirects(
  initialUrl: URL,
  init: RequestInit,
  allowlist: URL[],
  fetcher: typeof fetch,
  cacheable: boolean,
): Promise<Response> {
  let currentUrl = initialUrl;
  let currentInit = init;
  for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects++) {
    const response = await fetchUpstream(
      currentUrl,
      currentInit,
      fetcher,
      cacheable,
    );
    const location = response.headers.get('location');
    if (![301, 302, 303, 307, 308].includes(response.status) || !location) {
      return response;
    }
    const nextUrl = new URL(location, currentUrl);
    if (!redirectAllowed(nextUrl, allowlist)) {
      throw new Error('Redirect target is not allowed');
    }
    currentUrl = nextUrl;
    if (
      response.status === 303 ||
      ((response.status === 301 || response.status === 302) &&
        init.method !== 'GET' &&
        init.method !== 'HEAD')
    ) {
      currentInit = { ...currentInit, method: 'GET' };
    }
  }
  throw new Error('Too many redirects');
}

async function fetchUpstream(
  url: URL,
  init: RequestInit,
  fetcher: typeof fetch,
  cacheable: boolean,
): Promise<Response> {
  const cache = cloudflareCache();
  const cacheKey =
    cache && cacheable ? new Request(url.href, { method: 'GET' }) : null;
  if (cache && cacheKey) {
    try {
      const cached = await cache.match(cacheKey);
      if (cached) return cached;
    } catch {
      // Cache API is best-effort; fall through to the upstream fetch.
    }
  }
  const response = await fetcher(url.href, {
    ...init,
    redirect: 'manual',
    cf: cacheable
      ? { cacheTtl: CACHE_TTL_SECONDS, cacheEverything: true }
      : undefined,
  });
  if (cache && cacheKey && response.ok) {
    try {
      const headers = new Headers(response.headers);
      headers.set('Cache-Control', `public, max-age=${CACHE_TTL_SECONDS}`);
      const cachedCopy = new Response(response.clone().body, {
        headers,
        status: response.status,
        statusText: response.statusText,
      });
      await cache.put(cacheKey, cachedCopy);
      cachedUrls.add(url.href);
    } catch {
      // Ignore cache write failures.
    }
  }
  return response;
}

function cloudflareCache(): Cache | null {
  const globalCaches = (globalThis as { caches?: { default?: Cache } }).caches;
  return globalCaches?.default ?? null;
}

function isGitHubRequestTarget(targetUrl: URL): boolean {
  return (
    targetUrl.hostname === 'api.github.com' ||
    targetUrl.hostname === 'raw.githubusercontent.com' ||
    (targetUrl.hostname === 'github.com' &&
      targetUrl.pathname.includes('/releases/'))
  );
}

async function transformProxyResponse(
  response: Response,
  origin: string | null,
  cacheable: boolean,
): Promise<Response> {
  const contentType =
    response.headers.get('content-type') ?? 'application/octet-stream';
  const urlString = response.url.toLowerCase();
  const isLikelyJson =
    contentType.includes('application/json') ||
    urlString.includes('.json') ||
    urlString.includes('/manifest') ||
    urlString.includes('manifest.json') ||
    urlString.includes('package.json');
  const headers = corsHeaders(origin, {});
  if (cacheable && response.ok) {
    headers.set('Cache-Control', `public, max-age=${CACHE_TTL_SECONDS}`);
  }
  if (isLikelyJson) {
    const text = await response.text();
    try {
      const parsed: unknown = JSON.parse(text);
      const jsonHeaders: Record<string, string> = {};
      if (cacheable && response.ok) {
        jsonHeaders['Cache-Control'] = `public, max-age=${CACHE_TTL_SECONDS}`;
      }
      return jsonResponse(parsed, response.status, origin, jsonHeaders);
    } catch {
      headers.set('Content-Type', contentType || 'text/plain');
      return new Response(text, { status: response.status, headers });
    }
  }
  if (contentType.includes('text/')) {
    headers.set('Content-Type', contentType);
    return new Response(await response.text(), {
      status: response.status,
      headers,
    });
  }
  headers.set('Content-Type', 'application/json');
  const bytes = new Uint8Array(await response.arrayBuffer());
  const binaryHeaders: Record<string, string> = {};
  if (cacheable && response.ok) {
    binaryHeaders['Cache-Control'] = `public, max-age=${CACHE_TTL_SECONDS}`;
  }
  return jsonResponse(
    {
      data: Array.from(bytes),
      contentType,
      isBinary: true,
    },
    response.status,
    origin,
    binaryHeaders,
  );
}

function isBlockedHost(hostname: string): boolean {
  const host = hostname
    .replace(/^\[|\]$/g, '')
    .toLowerCase()
    .replace(/\.$/, '');
  if (
    host === '' ||
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.home.arpa')
  ) {
    return true;
  }
  if (host.includes(':')) return true;
  if (!host.includes('.')) return true;
  const ipv4 = parseIPv4(host);
  if (ipv4 === null) return false;
  const [a, b] = ipv4;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 0) return true;
  if (a === 192 && b === 168) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a === 198 && b === 51) return true;
  if (a === 203 && b === 0) return true;
  if (a >= 224) return true;
  return false;
}

function parseIPv4(hostname: string): [number, number, number, number] | null {
  const parts = hostname.split('.');
  if (parts.length !== 4) return null;
  const values = parts.map(part => {
    if (!/^\d{1,3}$/.test(part)) return null;
    const value = Number(part);
    return value >= 0 && value <= 255 ? value : null;
  });
  if (values.some(value => value === null)) return null;
  return values as [number, number, number, number];
}

function corsHeaders(
  origin: string | null,
  extra: Record<string, string>,
): Headers {
  const headers = new Headers(extra);
  if (origin !== null) headers.set('Access-Control-Allow-Origin', origin);
  return headers;
}

function jsonResponse(
  body: unknown,
  status = 200,
  origin: string | null = null,
  extraHeaders: Record<string, string> = {},
): Response {
  return Response.json(body, {
    status,
    headers: corsHeaders(origin, extraHeaders),
  });
}
