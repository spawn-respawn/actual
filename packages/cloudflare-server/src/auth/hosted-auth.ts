import { D1Repository } from '#server/d1-repository';
import type { BudgetFile, User } from '#server/d1-repository';

const encoder = new TextEncoder();

export type HostedAuthEnv = {
  DB?: D1Database;
  SINGLE_USER_TOKEN?: string;
  DISABLE_LEGACY_SINGLE_USER_TOKEN?: string;
};

export type HostedPrincipal =
  | { kind: 'legacy-owner' }
  | { kind: 'user'; user: User; tokenHash: string };

export async function authenticateHostedRequest(
  request: Request,
  env: HostedAuthEnv,
  options: { bodyToken?: unknown } = {},
): Promise<HostedPrincipal | Response> {
  const token = requestToken(request, options.bodyToken);
  if (token === null) return unauthorizedResponse();
  if (
    env.SINGLE_USER_TOKEN !== undefined &&
    token === env.SINGLE_USER_TOKEN &&
    env.DISABLE_LEGACY_SINGLE_USER_TOKEN !== 'true'
  ) {
    return { kind: 'legacy-owner' };
  }
  if (!env.DB) return unauthorizedResponse();
  try {
    const repository = new D1Repository(env.DB);
    const tokenHash = await hashSessionToken(token);
    const session = await repository.getSessionWithUser(tokenHash);
    if (session === null || !session.user.enabled) {
      return unauthorizedResponse();
    }
    if (session.expiresAt !== -1 && session.expiresAt * 1000 <= Date.now()) {
      return jsonError(401, 'token-expired');
    }
    return { kind: 'user', user: session.user, tokenHash };
  } catch {
    return unauthorizedResponse();
  }
}

export async function resolvePrincipalUser(
  repository: D1Repository,
  principal: HostedPrincipal,
): Promise<User> {
  if (principal.kind === 'user') return principal.user;
  const owner = await repository.findOwner();
  if (owner !== null) return owner;
  const existing = await repository.getUser('single-user');
  if (existing !== null) return existing;
  try {
    await repository.createUser({
      id: 'single-user',
      userName: '',
      displayName: '',
      role: 'ADMIN',
      enabled: true,
      owner: true,
    });
  } catch {
    const created = await repository.getUser('single-user');
    if (created !== null) return created;
  }
  const created = await repository.getUser('single-user');
  if (created === null) throw new Error('Owner account unavailable');
  return created;
}

export async function canAccessHostedBudget(
  repository: D1Repository,
  principal: HostedPrincipal,
): Promise<boolean> {
  if (principal.kind === 'legacy-owner') return true;
  if (principal.user.role === 'ADMIN' || principal.user.owner) return true;
  try {
    const file = await repository.getFile('hosted-budget');
    if (file === null) return false;
    return repository.hasFileAccess('hosted-budget', principal.user.id);
  } catch {
    return false;
  }
}

export function canAccessFile(
  repository: D1Repository,
  principal: HostedPrincipal,
  file: BudgetFile,
): Promise<boolean> | boolean {
  if (principal.kind === 'legacy-owner') return true;
  if (
    principal.user.role === 'ADMIN' ||
    principal.user.owner ||
    file.ownerId === principal.user.id
  ) {
    return true;
  }
  return repository.hasFileAccess(file.id, principal.user.id);
}

export function canManageFile(
  _repository: D1Repository,
  principal: HostedPrincipal,
  file: BudgetFile,
): boolean {
  if (principal.kind === 'legacy-owner') return true;
  return (
    principal.user.role === 'ADMIN' ||
    principal.user.owner ||
    file.ownerId === principal.user.id
  );
}

export async function hashSessionToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(token));
  return Array.from(new Uint8Array(digest), byte =>
    byte.toString(16).padStart(2, '0'),
  ).join('');
}

export function requestToken(
  request: Request,
  bodyToken?: unknown,
): string | null {
  if (typeof bodyToken === 'string' && bodyToken.length > 0) return bodyToken;
  const headerToken = request.headers.get('x-actual-token');
  if (headerToken) return headerToken;
  const authorization = request.headers.get('authorization');
  if (authorization?.startsWith('Bearer ')) {
    return authorization.slice('Bearer '.length);
  }
  return null;
}

export function unauthorizedResponse(): Response {
  return jsonError(401, 'unauthorized', 'token-not-found');
}

export function jsonError(
  status: number,
  reason: string,
  details?: string,
): Response {
  return Response.json(
    {
      status: 'error',
      reason,
      ...(details === undefined ? {} : { details }),
    },
    {
      status,
      headers: { 'Cache-Control': 'private, no-store' },
    },
  );
}
