import {
  hashPassword,
  isValidPassword,
  verifyPassword,
} from '#server/auth/password';
import { D1Repository } from '#server/d1-repository';
import { recordFailure } from '#server/ops/observability';

const RATE_LIMIT_WINDOW_SECONDS = 15 * 60;
const RATE_LIMIT_MAX_ATTEMPTS = 5;
const encoder = new TextEncoder();

export type AuthEnv = {
  DB: D1Database;
  SESSION_TTL_SECONDS?: string | number;
};

type AccountRoute =
  | { name: 'needs-bootstrap'; method: 'GET' }
  | { name: 'login-methods'; method: 'GET' }
  | { name: 'bootstrap'; method: 'POST' }
  | { name: 'login'; method: 'POST' }
  | { name: 'validate'; method: 'GET' }
  | { name: 'change-password'; method: 'POST' }
  | { name: 'server-prefs'; method: 'POST' }
  | { name: 'logout'; method: 'POST' };

export async function handleAccountRequest(
  request: Request,
  env: AuthEnv,
  pathname: string,
): Promise<Response> {
  const route = parseRoute(pathname);
  if (route === null) return errorResponse(404, 'not-found');
  if (request.method !== route.method) {
    return new Response(null, {
      status: 405,
      headers: { Allow: route.method },
    });
  }
  const repository = new D1Repository(env.DB);
  switch (route.name) {
    case 'needs-bootstrap':
      return needsBootstrap(repository);
    case 'login-methods':
      return loginMethods(repository);
    case 'bootstrap':
      return bootstrap(request, env, repository);
    case 'login':
      return login(request, env, repository);
    case 'validate':
      return validate(request, repository);
    case 'change-password':
      return changePassword(request, repository);
    case 'server-prefs':
      return serverPrefs(request, repository);
    case 'logout':
      return logout(request, repository);
    default:
      return errorResponse(404, 'not-found');
  }
}

function parseRoute(pathname: string): AccountRoute | null {
  const routes: Record<string, AccountRoute> = {
    '/account/needs-bootstrap': { name: 'needs-bootstrap', method: 'GET' },
    '/account/login-methods': { name: 'login-methods', method: 'GET' },
    '/account/bootstrap': { name: 'bootstrap', method: 'POST' },
    '/account/login': { name: 'login', method: 'POST' },
    '/account/validate': { name: 'validate', method: 'GET' },
    '/account/change-password': { name: 'change-password', method: 'POST' },
    '/account/server-prefs': { name: 'server-prefs', method: 'POST' },
    '/account/logout': { name: 'logout', method: 'POST' },
  };
  return Object.hasOwn(routes, pathname) ? routes[pathname] : null;
}

async function needsBootstrap(repository: D1Repository): Promise<Response> {
  const bootstrapped = (await repository.getPasswordAuth()) !== null;
  return okResponse({
    bootstrapped,
    loginMethod: 'password',
    availableLoginMethods: [
      { method: 'password', active: true, displayName: 'Password' },
    ],
    multiuser: false,
  });
}

async function loginMethods(repository: D1Repository): Promise<Response> {
  const bootstrapped = (await repository.getPasswordAuth()) !== null;
  return jsonResponse({
    status: 'ok',
    methods: bootstrapped
      ? [{ method: 'password', active: true, displayName: 'Password' }]
      : [],
  });
}

async function bootstrap(
  request: Request,
  env: AuthEnv,
  repository: D1Repository,
): Promise<Response> {
  const body = await readJsonObject(request);
  if (body === null) return errorResponse(400, 'invalid-login-settings');
  const key = await rateLimitKey(request);
  const now = Math.floor(Date.now() / 1000);
  if (await isRateLimited(env.DB, key, now)) {
    recordFailure('auth_rate_limited');
    return errorResponse(429, 'too-many-requests');
  }
  const fail = async (status: number, reason: string): Promise<Response> => {
    recordFailure('auth_failure');
    await recordAuthFailure(env.DB, key, now);
    return errorResponse(status, reason);
  };

  const passEnabled = Object.hasOwn(body, 'password');
  const openIdEnabled = Object.hasOwn(body, 'openId');
  if (!passEnabled && !openIdEnabled) {
    return fail(400, 'no-auth-method-selected');
  }
  if (passEnabled && openIdEnabled) {
    return fail(400, 'max-one-method-allowed');
  }
  if (openIdEnabled) {
    return fail(400, 'openid-not-supported');
  }
  if (!isValidPassword(body.password)) {
    return fail(400, 'invalid-password');
  }
  if ((await repository.getPasswordAuth()) !== null) {
    return fail(400, 'already-bootstrapped');
  }

  let owner = await repository.findOwner();
  if (owner === null) {
    const userId = crypto.randomUUID();
    await repository.createUser({
      id: userId,
      userName: '',
      displayName: '',
      role: 'ADMIN',
      enabled: true,
      owner: true,
    });
    owner = await repository.getUser(userId);
  }
  if (owner === null) return fail(500, 'bootstrap-failed');

  const credential = await hashPassword(body.password);
  await repository.setPasswordAuth(owner.id, credential);
  const token = await createSession(repository, env, owner.id);
  return okResponse({ token });
}

async function login(
  request: Request,
  env: AuthEnv,
  repository: D1Repository,
): Promise<Response> {
  const body = await readJsonObject(request);
  if (body === null) return errorResponse(400, 'invalid-request');
  const key = await rateLimitKey(request);
  const now = Math.floor(Date.now() / 1000);
  if (await isRateLimited(env.DB, key, now)) {
    recordFailure('auth_rate_limited');
    return errorResponse(429, 'too-many-requests');
  }
  const fail = async (reason = 'invalid-password'): Promise<Response> => {
    recordFailure('auth_failure');
    await recordAuthFailure(env.DB, key, now);
    return errorResponse(400, reason);
  };

  if (
    body.loginMethod !== undefined &&
    body.loginMethod !== 'password' &&
    body.loginMethod !== 'header'
  ) {
    return fail('invalid-login-method');
  }
  if (body.loginMethod === 'header') {
    return fail('header-auth-not-supported');
  }
  const password = body.password;
  if (!isValidPassword(password)) return fail();
  const auth = await repository.getPasswordAuth();
  if (auth === null) return fail();
  const result = await verifyPassword(password, auth.credential);
  if (!result.valid) return fail();
  if (!auth.user.enabled) return fail();

  if (result.needsUpgrade) {
    const upgraded = await hashPassword(password);
    await repository.setPasswordAuth(auth.userId, upgraded);
  }
  const token = await createSession(repository, env, auth.userId);
  return okResponse({ token });
}

async function validate(
  request: Request,
  repository: D1Repository,
): Promise<Response> {
  const session = await authenticate(request, repository);
  if (session instanceof Response) return session;
  return okResponse({
    validated: true,
    userName: session.user.userName,
    permission: session.user.role,
    userId: session.user.id,
    displayName: session.user.displayName,
    loginMethod: session.authMethod,
    prefs: await repository.getServerPrefs(),
  });
}

async function changePassword(
  request: Request,
  repository: D1Repository,
): Promise<Response> {
  const body = await readJsonObject(request);
  if (body === null) return errorResponse(400, 'invalid-request');
  const session = await authenticate(request, repository, body);
  if (session instanceof Response) return session;
  if (session.user.role !== 'ADMIN') {
    return forbidden('permission-not-found');
  }
  if (session.authMethod !== 'password') {
    return forbidden('password-auth-not-active');
  }
  if (!isValidPassword(body.password)) {
    return errorResponse(400, 'invalid-password');
  }
  const auth = await repository.getPasswordAuth();
  if (auth === null) return errorResponse(400, 'no-password-method');
  const credential = await hashPassword(body.password);
  await repository.setPasswordAuth(auth.userId, credential);
  await repository.deleteSessionsForUser(session.userId, session.tokenHash);
  return okResponse({});
}

async function serverPrefs(
  request: Request,
  repository: D1Repository,
): Promise<Response> {
  const body = await readJsonObject(request);
  if (body === null) return errorResponse(400, 'invalid-prefs');
  const session = await authenticate(request, repository, body);
  if (session instanceof Response) return session;
  if (session.user.role !== 'ADMIN') {
    return forbidden('permission-not-found');
  }
  const prefs = body.prefs;
  if (prefs === null || typeof prefs !== 'object' || Array.isArray(prefs)) {
    return errorResponse(400, 'invalid-prefs');
  }
  const entries: Record<string, string | null> = {};
  for (const [key, value] of Object.entries(prefs)) {
    if (
      value !== null &&
      typeof value !== 'string' &&
      typeof value !== 'number' &&
      typeof value !== 'boolean'
    ) {
      return errorResponse(400, 'invalid-prefs');
    }
    entries[key] = value === null ? null : String(value);
  }
  await repository.setServerPrefs(entries);
  return okResponse({});
}

async function logout(
  request: Request,
  repository: D1Repository,
): Promise<Response> {
  const body = await readJsonObject(request);
  const session = await authenticate(request, repository, body ?? {});
  if (session instanceof Response) return session;
  await repository.deleteSession(session.tokenHash);
  return okResponse({});
}

async function authenticate(
  request: Request,
  repository: D1Repository,
  body?: Record<string, unknown>,
): Promise<AuthenticatedSession | Response> {
  const token = sessionToken(request, body);
  if (token === null) {
    recordFailure('auth_unauthorized');
    return errorResponse(401, 'unauthorized', 'token-not-found');
  }
  const tokenHash = await hashToken(token);
  const session = await repository.getSessionWithUser(tokenHash);
  if (session === null || !session.user.enabled) {
    return errorResponse(401, 'unauthorized', 'token-not-found');
  }
  if (session.expiresAt !== -1 && session.expiresAt * 1000 <= Date.now()) {
    return errorResponse(401, 'token-expired');
  }
  return session;
}

type AuthenticatedSession = NonNullable<
  Awaited<ReturnType<D1Repository['getSessionWithUser']>>
>;

function sessionToken(
  request: Request,
  body?: Record<string, unknown>,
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

async function createSession(
  repository: D1Repository,
  env: AuthEnv,
  userId: string,
): Promise<string> {
  const tokenBytes = crypto.getRandomValues(new Uint8Array(32));
  const token = Array.from(tokenBytes, byte =>
    byte.toString(16).padStart(2, '0'),
  ).join('');
  const expiresAt = sessionExpiresAt(env);
  await repository.deleteSessionsForUser(userId);
  await repository.createSession({
    tokenHash: await hashToken(token),
    userId,
    authMethod: 'password',
    expiresAt,
  });
  return token;
}

function sessionExpiresAt(env: AuthEnv): number {
  const raw = env.SESSION_TTL_SECONDS;
  if (raw === undefined || raw === '' || raw === 'never') return -1;
  const ttl = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isSafeInteger(ttl) || ttl <= 0) return -1;
  return Math.floor(Date.now() / 1000) + ttl;
}

async function hashToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(token));
  return Array.from(new Uint8Array(digest), byte =>
    byte.toString(16).padStart(2, '0'),
  ).join('');
}

async function readJsonObject(
  request: Request,
): Promise<Record<string, unknown> | null> {
  try {
    const value: unknown = await request.json();
    return value !== null && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

async function rateLimitKey(request: Request): Promise<string> {
  const ip =
    request.headers.get('cf-connecting-ip') ??
    request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ??
    'unknown';
  return `auth:${ip}`;
}

async function isRateLimited(
  db: D1Database,
  key: string,
  now: number,
): Promise<boolean> {
  const row = await db
    .prepare(
      'SELECT window_start, attempts FROM auth_rate_limits WHERE key = ?',
    )
    .bind(key)
    .first<{ window_start: number; attempts: number }>();
  return (
    row !== null &&
    now - row.window_start < RATE_LIMIT_WINDOW_SECONDS &&
    row.attempts >= RATE_LIMIT_MAX_ATTEMPTS
  );
}

async function recordAuthFailure(
  db: D1Database,
  key: string,
  now: number,
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO auth_rate_limits (key, window_start, attempts)
       VALUES (?, ?, 1)
       ON CONFLICT(key) DO UPDATE SET
         attempts = CASE WHEN ? - window_start >= ? THEN 1 ELSE attempts + 1 END,
         window_start = CASE WHEN ? - window_start >= ? THEN ? ELSE window_start END`,
    )
    .bind(
      key,
      now,
      now,
      RATE_LIMIT_WINDOW_SECONDS,
      now,
      RATE_LIMIT_WINDOW_SECONDS,
      now,
    )
    .run();
}

function okResponse(data: Record<string, unknown>): Response {
  return jsonResponse({ status: 'ok', data });
}

function errorResponse(
  status: number,
  reason: string,
  details?: string,
): Response {
  return jsonResponse(
    {
      status: 'error',
      reason,
      ...(details === undefined ? {} : { details }),
    },
    status,
  );
}

function forbidden(details: string): Response {
  return jsonResponse({ status: 'error', reason: 'forbidden', details }, 403);
}

function jsonResponse(body: Record<string, unknown>, status = 200): Response {
  return Response.json(body, {
    status,
    headers: { 'Cache-Control': 'private, no-store' },
  });
}
