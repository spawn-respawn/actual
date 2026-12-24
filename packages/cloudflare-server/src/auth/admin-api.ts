import {
  authenticateHostedRequest,
  jsonError,
  resolvePrincipalUser,
} from '#server/auth/hosted-auth';
import type { HostedAuthEnv, HostedPrincipal } from '#server/auth/hosted-auth';
import { D1Repository } from '#server/d1-repository';
import type { User, UserRole } from '#server/d1-repository';

export type AdminEnv = HostedAuthEnv & { DB?: D1Database };

type AdminRoute =
  | 'owner-created'
  | 'users-list'
  | 'users-create'
  | 'users-update'
  | 'users-delete'
  | 'access-list'
  | 'access-grant'
  | 'access-revoke'
  | 'access-users'
  | 'access-transfer';

export async function handleAdminRequest(
  request: Request,
  env: AdminEnv,
  pathname: string,
): Promise<Response | null> {
  if (!pathname.startsWith('/admin')) return null;
  const normalized = normalizePath(pathname);
  const route = routeFor(request.method, normalized);
  if (route === null) return new Response('Not found', { status: 404 });
  if (!env.DB) return jsonError(503, 'server-not-configured');
  const repository = new D1Repository(env.DB);

  if (route === 'owner-created') {
    const count = await repository.getOwnerCount();
    return Response.json(count > 0);
  }

  const body =
    request.method === 'GET' || request.method === 'HEAD'
      ? null
      : await readJsonObject(request);
  if (request.method !== 'GET' && request.method !== 'HEAD' && body === null) {
    return jsonError(400, 'invalid-request');
  }
  const auth = await authenticateHostedRequest(request, env, {
    bodyToken: body?.token,
  });
  if (auth instanceof Response) return auth;
  const actor =
    auth.kind === 'legacy-owner'
      ? await resolvePrincipalUser(repository, auth)
      : auth.user;
  const requireAdmin = () =>
    actor.role === 'ADMIN' ? null : forbidden('permission-not-found');

  switch (route) {
    case 'users-list':
      return listUsers(repository);
    case 'users-create':
      return requireAdmin() ?? createUser(repository, body ?? {});
    case 'users-update':
      return requireAdmin() ?? updateUser(repository, body ?? {});
    case 'users-delete':
      return requireAdmin() ?? deleteUsers(repository, body ?? {});
    case 'access-list':
      return listAccess(repository, actor, request, auth);
    case 'access-grant':
      return grantAccess(repository, actor, body ?? {}, auth);
    case 'access-revoke':
      return revokeAccess(repository, actor, request, body ?? {}, auth);
    case 'access-users':
      return listAccessUsers(repository, request, auth);
    case 'access-transfer':
      return transferOwnership(repository, actor, body ?? {}, auth);
    default:
      return new Response('Not found', { status: 404 });
  }
}

function routeFor(method: string, path: string): AdminRoute | null {
  if (method === 'GET' && path === '/admin/owner-created') {
    return 'owner-created';
  }
  if (path === '/admin/users' || path === '/admin/users/') {
    if (method === 'GET') return 'users-list';
    if (method === 'POST') return 'users-create';
    if (method === 'PATCH') return 'users-update';
    if (method === 'DELETE') return 'users-delete';
  }
  if (path === '/admin/access' || path === '/admin/access/') {
    if (method === 'GET') return 'access-list';
    if (method === 'POST') return 'access-grant';
    if (method === 'DELETE') return 'access-revoke';
  }
  if (method === 'GET' && path === '/admin/access/users') {
    return 'access-users';
  }
  if (
    method === 'POST' &&
    (path === '/admin/access/transfer-ownership' ||
      path === '/admin/access/transfer-ownership/')
  ) {
    return 'access-transfer';
  }
  return null;
}

async function listUsers(repository: D1Repository): Promise<Response> {
  const users = await repository.listUsers();
  return Response.json(users);
}

async function createUser(
  repository: D1Repository,
  body: Record<string, unknown>,
): Promise<Response> {
  const validation = validateUserInput(body);
  if (validation instanceof Response) return validation;
  if (await repository.getUserByUserName(validation.userName)) {
    return jsonError(
      400,
      'user-already-exists',
      `User ${validation.userName} already exists`,
    );
  }
  const id = crypto.randomUUID();
  await repository.createUser({
    id,
    userName: validation.userName,
    displayName: validation.displayName,
    role: validation.role,
    enabled: validation.enabled,
    owner: false,
  });
  return Response.json({ status: 'ok', data: { id } });
}

async function updateUser(
  repository: D1Repository,
  body: Record<string, unknown>,
): Promise<Response> {
  const id = body.id;
  if (typeof id !== 'string' || !id) {
    return jsonError(400, 'user-cant-be-empty', 'User cannot be empty');
  }
  const validation = validateUserInput(body);
  if (validation instanceof Response) return validation;
  const existing = await repository.getUser(id);
  if (existing === null) {
    return jsonError(
      400,
      'cannot-find-user-to-update',
      `Cannot find user ${validation.userName} to update`,
    );
  }
  const duplicate = await repository.getUserByUserName(validation.userName);
  if (duplicate !== null && duplicate.id !== id) {
    return jsonError(
      400,
      'user-already-exists',
      `User ${validation.userName} already exists`,
    );
  }
  await repository.updateUser(id, {
    userName: validation.userName,
    displayName: validation.displayName,
    role: validation.role,
    enabled: validation.enabled,
  });
  return Response.json({ status: 'ok', data: { id } });
}

function validateUserInput(body: Record<string, unknown>):
  | {
      userName: string;
      displayName: string;
      role: UserRole;
      enabled: boolean;
    }
  | Response {
  const userName = typeof body.userName === 'string' ? body.userName : '';
  if (!userName) {
    return jsonError(400, 'user-cant-be-empty', 'Username cannot be empty');
  }
  const role = body.role;
  if (!role) {
    return jsonError(400, 'role-cant-be-empty', 'Role cannot be empty');
  }
  if (role !== 'BASIC' && role !== 'ADMIN') {
    return jsonError(
      400,
      'role-does-not-exists',
      'Selected role does not exist',
    );
  }
  return {
    userName,
    displayName: typeof body.displayName === 'string' ? body.displayName : '',
    role,
    enabled: Boolean(body.enabled),
  };
}

async function deleteUsers(
  repository: D1Repository,
  body: Record<string, unknown>,
): Promise<Response> {
  const ids = body.ids;
  if (!Array.isArray(ids) || ids.some(id => typeof id !== 'string')) {
    return jsonError(400, 'invalid-request');
  }
  const owner = await repository.findOwner();
  let deleted = 0;
  for (const id of ids as string[]) {
    if (owner !== null && id === owner.id) continue;
    if (owner !== null) {
      await repository.transferAllFileOwnership(id, owner.id);
    }
    if (await repository.deleteUser(id)) deleted++;
  }
  if (deleted === ids.length) {
    return Response.json({
      status: 'ok',
      data: { someDeletionsFailed: false },
    });
  }
  return jsonError(400, 'not-all-deleted', '');
}

async function hasFilePermission(
  repository: D1Repository,
  fileId: unknown,
  auth: HostedPrincipal,
  required: 'read' | 'manage',
): Promise<{ ok: true; fileId: string } | { ok: false; response: Response }> {
  if (typeof fileId !== 'string' || !fileId) {
    return {
      ok: false,
      response: jsonError(404, 'invalid-file-id', 'File not found at server'),
    };
  }
  const file = await repository.getFile(fileId);
  if (file === null) {
    return {
      ok: false,
      response: jsonError(404, 'invalid-file-id', 'File not found at server'),
    };
  }
  const allowed =
    auth.kind === 'legacy-owner' ||
    auth.user.role === 'ADMIN' ||
    file.ownerId === auth.user.id;
  if (!allowed) {
    return {
      ok: false,
      response: jsonError(
        required === 'read' ? 400 : 400,
        'file-denied',
        "You don't have permissions over this file",
      ),
    };
  }
  return { ok: true, fileId };
}

async function listAccess(
  repository: D1Repository,
  _admin: User,
  request: Request,
  auth: HostedPrincipal,
): Promise<Response> {
  const fileId = new URL(request.url).searchParams.get('fileId');
  const permission = await hasFilePermission(repository, fileId, auth, 'read');
  if (!permission.ok) return permission.response;
  const rows = await repository.listFileAccess(permission.fileId);
  return Response.json(
    rows
      .filter(row => row.haveAccess || row.owner)
      .map(row => ({
        userId: row.userId,
        userName: row.userName,
        displayName: row.displayName,
        owner: row.owner,
      })),
  );
}

async function listAccessUsers(
  repository: D1Repository,
  request: Request,
  auth: HostedPrincipal,
): Promise<Response> {
  const fileId = new URL(request.url).searchParams.get('fileId');
  const permission = await hasFilePermission(repository, fileId, auth, 'read');
  if (!permission.ok) return permission.response;
  const rows = await repository.listFileAccess(permission.fileId);
  return Response.json(
    rows.map(row => ({
      userId: row.userId,
      userName: row.userName,
      displayName: row.displayName,
      haveAccess: row.haveAccess ? 1 : 0,
      owner: row.owner ? 1 : 0,
    })),
  );
}

async function grantAccess(
  repository: D1Repository,
  _admin: User,
  body: Record<string, unknown>,
  auth: HostedPrincipal,
): Promise<Response> {
  const permission = await hasFilePermission(
    repository,
    body.fileId,
    auth,
    'manage',
  );
  if (!permission.ok) return permission.response;
  const userId = body.userId;
  if (typeof userId !== 'string' || !userId) {
    return jsonError(400, 'user-cant-be-empty', 'User cannot be empty');
  }
  if ((await repository.getUser(userId)) === null) {
    return jsonError(400, 'user-not-found', 'User not found');
  }
  const existing = await repository.listFileAccess(permission.fileId);
  if (existing.find(row => row.userId === userId && row.haveAccess)) {
    return jsonError(
      400,
      'user-already-have-access',
      'User already have access',
    );
  }
  try {
    await repository.grantFileAccess(permission.fileId, userId);
  } catch {
    return jsonError(
      400,
      'user-already-have-access',
      'User already have access',
    );
  }
  return Response.json({ status: 'ok', data: {} });
}

async function revokeAccess(
  repository: D1Repository,
  _admin: User,
  request: Request,
  body: Record<string, unknown>,
  auth: HostedPrincipal,
): Promise<Response> {
  const fileId = new URL(request.url).searchParams.get('fileId');
  const permission = await hasFilePermission(
    repository,
    fileId,
    auth,
    'manage',
  );
  if (!permission.ok) return permission.response;
  const ids = body.ids;
  if (!Array.isArray(ids) || ids.some(id => typeof id !== 'string')) {
    return jsonError(400, 'invalid-request');
  }
  const existing = await repository.listFileAccess(permission.fileId);
  const granted = new Set(
    existing.filter(row => row.haveAccess).map(row => row.userId),
  );
  let totalDeleted = 0;
  for (const id of ids as string[]) {
    if (!granted.has(id)) continue;
    await repository.revokeFileAccess(permission.fileId, id);
    totalDeleted++;
  }
  if (totalDeleted === ids.length) {
    return Response.json({
      status: 'ok',
      data: { someDeletionsFailed: false },
    });
  }
  return jsonError(400, 'not-all-deleted', '');
}

async function transferOwnership(
  repository: D1Repository,
  _admin: User,
  body: Record<string, unknown>,
  auth: HostedPrincipal,
): Promise<Response> {
  const permission = await hasFilePermission(
    repository,
    body.fileId,
    auth,
    'manage',
  );
  if (!permission.ok) return permission.response;
  const newUserId = body.newUserId;
  if (typeof newUserId !== 'string' || !newUserId) {
    return jsonError(400, 'user-cant-be-empty', 'Username cannot be empty');
  }
  if ((await repository.getUser(newUserId)) === null) {
    return jsonError(400, 'new-user-not-found', 'New user not found');
  }
  if (!(await repository.transferFileOwnership(permission.fileId, newUserId))) {
    return jsonError(404, 'invalid-file-id', 'File not found at server');
  }
  return Response.json({ status: 'ok', data: {} });
}

function forbidden(details: string): Response {
  return jsonError(403, 'forbidden', details);
}

function normalizePath(pathname: string): string {
  if (pathname.length > 1 && pathname.endsWith('/')) {
    return pathname.slice(0, -1);
  }
  return pathname;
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
