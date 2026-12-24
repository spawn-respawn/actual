import {
  authenticateHostedRequest,
  canAccessFile,
  canManageFile,
  jsonError,
  resolvePrincipalUser,
} from '#server/auth/hosted-auth';
import type { HostedAuthEnv, HostedPrincipal } from '#server/auth/hosted-auth';
import { D1Repository } from '#server/d1-repository';
import type { BudgetFile } from '#server/d1-repository';
import { enforceRateLimit } from '#server/ops/rate-limit';

const FILE_ID_REGEX = /^[a-zA-Z0-9_-]+$/;
const MAX_FILE_ID_LENGTH = 256;
const DEFAULT_UPLOAD_LIMIT = 50 * 1024 * 1024;
const DEFAULT_FILE_NAME_LIMIT = 500;

export type FilesEnv = HostedAuthEnv & {
  DB?: D1Database;
  SNAPSHOTS?: R2Bucket;
  FILES?: R2Bucket;
  FILE_UPLOAD_LIMIT_BYTES?: string | number;
  SYNC_GROUPS?: DurableObjectNamespace;
};

type FileApiRoute =
  | 'user-get-key'
  | 'user-create-key'
  | 'reset-user-file'
  | 'upload-user-file'
  | 'download-user-file'
  | 'update-user-filename'
  | 'list-user-files'
  | 'get-user-file-info'
  | 'delete-user-file';

const routes: Record<string, FileApiRoute> = {
  '/sync/user-get-key': 'user-get-key',
  '/sync/user-create-key': 'user-create-key',
  '/sync/reset-user-file': 'reset-user-file',
  '/sync/upload-user-file': 'upload-user-file',
  '/sync/download-user-file': 'download-user-file',
  '/sync/update-user-filename': 'update-user-filename',
  '/sync/list-user-files': 'list-user-files',
  '/sync/get-user-file-info': 'get-user-file-info',
  '/sync/delete-user-file': 'delete-user-file',
  '/list-user-files': 'list-user-files',
};

export async function handleFilesRequest(
  request: Request,
  env: FilesEnv,
  pathname: string,
): Promise<Response | null> {
  const route = routes[pathname];
  if (!route) return null;
  if (!env.DB) return jsonError(503, 'server-not-configured');
  const repository = new D1Repository(env.DB);

  if (route === 'list-user-files') {
    return listUserFiles(request, env, repository, pathname);
  }
  if (route === 'upload-user-file') {
    return uploadUserFile(request, env, repository);
  }
  if (route === 'download-user-file') {
    return downloadUserFile(request, env, repository);
  }
  if (route === 'get-user-file-info') {
    return getUserFileInfo(request, env, repository);
  }

  const body = await readJsonObject(request);
  if (body === null) return textError(400, 'Invalid JSON');
  const auth = await authenticateHostedRequest(request, env, {
    bodyToken: body.token,
  });
  if (auth instanceof Response) return auth;
  if (route === 'user-get-key') {
    return getUserKey(repository, auth, body);
  }
  if (route === 'user-create-key') {
    return userCreateKey(repository, auth, body);
  }
  if (route === 'reset-user-file') {
    return resetUserFile(env, repository, auth, body);
  }
  if (route === 'update-user-filename') {
    return updateUserFilename(repository, auth, body);
  }
  return deleteUserFile(env, repository, auth, body);
}

async function listUserFiles(
  request: Request,
  env: FilesEnv,
  repository: D1Repository,
  pathname: string,
): Promise<Response> {
  if (
    env.SINGLE_USER_TOKEN !== undefined &&
    request.headers.get('x-actual-token') === env.SINGLE_USER_TOKEN &&
    pathname === '/list-user-files'
  ) {
    return legacyHostedFileList();
  }
  const auth = await authenticateHostedRequest(request, env);
  if (auth instanceof Response) return auth;
  if (auth.kind === 'legacy-owner' && pathname === '/list-user-files') {
    return legacyHostedFileList();
  }
  if (auth.kind === 'legacy-owner') {
    return legacyHostedFileList();
  }
  const files = await repository.listAccessibleFiles(auth.user.id);
  const data = await Promise.all(
    files.map(async file => {
      const access = await repository.listFileAccess(file.id);
      return {
        deleted: 0,
        fileId: file.id,
        groupId: file.currentGroupId,
        name: file.name,
        encryptKeyId: file.encryptionKeyId,
        owner: file.ownerId,
        usersWithAccess: access
          .filter(row => row.owner || row.haveAccess)
          .map(row => ({
            userId: row.userId,
            userName: row.userName,
            displayName: row.displayName,
            owner: row.owner,
          })),
      };
    }),
  );
  return Response.json({
    status: 'ok',
    data,
  });
}

function legacyHostedFileList(): Response {
  return Response.json({
    status: 'ok',
    data: [
      {
        deleted: false,
        fileId: 'hosted-budget',
        groupId: 'hosted-budget',
        name: 'Hosted Budget',
        encryptKeyId: '',
        owner: 'single-user',
        usersWithAccess: [],
      },
    ],
  });
}

async function uploadUserFile(
  request: Request,
  env: FilesEnv,
  repository: D1Repository,
): Promise<Response> {
  const auth = await authenticateHostedRequest(request, env);
  if (auth instanceof Response) return auth;
  const rateLimited = await enforceRateLimit(
    env.DB!,
    request,
    'upload',
    60,
    60,
  );
  if (rateLimited !== null) return rateLimited;
  const nameHeader = request.headers.get('x-actual-name');
  if (typeof nameHeader !== 'string') {
    return textError(400, 'single x-actual-name is required');
  }
  let name: string;
  try {
    name = decodeURIComponent(nameHeader);
  } catch {
    return textError(400, 'invalid x-actual-name');
  }
  if (name.length > DEFAULT_FILE_NAME_LIMIT) {
    return textError(400, 'invalid x-actual-name');
  }
  const fileId = request.headers.get('x-actual-file-id');
  if (!fileId) return textError(400, 'fileId is required');
  if (!isValidFileId(fileId)) return textError(400, 'invalid fileId');
  const groupIdHeader = request.headers.get('x-actual-group-id');
  let groupId: string | null = groupIdHeader || null;
  if (groupId !== null && !isValidGroupId(groupId)) {
    return textError(400, 'invalid groupId');
  }
  const encryptMeta = request.headers.get('x-actual-encrypt-meta');
  let keyId: string | null = null;
  if (encryptMeta !== null) {
    try {
      const parsed: unknown = JSON.parse(encryptMeta);
      if (
        parsed !== null &&
        typeof parsed === 'object' &&
        'keyId' in parsed &&
        typeof parsed.keyId === 'string'
      ) {
        keyId = parsed.keyId;
      }
    } catch {
      return textError(400, 'invalid encrypt meta');
    }
  }
  const syncFormatVersion = request.headers.get('x-actual-format');

  const rawFile = await repository.getRawFile(fileId);
  const currentFile = rawFile !== null && !rawFile.deleted ? rawFile : null;
  if (currentFile !== null) {
    if (!(await canAccessFile(repository, auth, currentFile))) {
      return textError(403, 'file-access-not-allowed');
    }
    const validation = validateUploadedFile(groupId, keyId, currentFile);
    if (validation !== null) return textError(400, validation);
  }

  const limit = uploadLimit(env);
  const contentLength = Number(request.headers.get('content-length') ?? '0');
  if (Number.isFinite(contentLength) && contentLength > limit) {
    return textError(413, 'file-too-large');
  }
  const bytes = await request.arrayBuffer();
  if (bytes.byteLength > limit) return textError(413, 'file-too-large');
  const bucket = fileBucket(env);
  if (bucket === null) {
    return jsonError(503, 'storage-not-configured');
  }
  try {
    await bucket.put(fileKey(fileId), bytes, {
      httpMetadata: { contentType: 'application/octet-stream' },
    });
  } catch {
    return Response.json({ status: 'error' }, { status: 500 });
  }

  if (currentFile === null && rawFile === null) {
    const owner = await resolvePrincipalUser(repository, auth);
    const newGroupId = crypto.randomUUID();
    await repository.createFile({
      id: fileId,
      ownerId: owner.id,
      name,
      currentGroupId: newGroupId,
      syncVersion: syncFormatVersion,
      encryptionMeta: encryptMeta,
    });
    return Response.json({ status: 'ok', groupId: newGroupId });
  }

  if (groupId === null) {
    groupId = crypto.randomUUID();
  }
  await repository.updateFile(fileId, {
    currentGroupId: groupId,
    syncVersion: syncFormatVersion,
    encryptionMeta: encryptMeta,
    name,
    deleted: false,
  });
  return Response.json({ status: 'ok', groupId });
}

async function downloadUserFile(
  request: Request,
  env: FilesEnv,
  repository: D1Repository,
): Promise<Response> {
  const auth = await authenticateHostedRequest(request, env);
  if (auth instanceof Response) return auth;
  const fileId = request.headers.get('x-actual-file-id');
  if (!fileId) return textError(400, 'Single file ID is required');
  if (!isValidFileId(fileId)) return textError(400, 'invalid fileId');
  const file = await getAccessibleFile(repository, auth, fileId);
  if (file instanceof Response) return file;
  const bucket = fileBucket(env);
  if (bucket === null) return jsonError(503, 'storage-not-configured');
  const object = await bucket.get(fileKey(fileId));
  if (object === null) return textError(404, 'file-not-found');
  return new Response(object.body, {
    status: 200,
    headers: {
      'Content-Disposition': `attachment;filename=${fileId}`,
      'Content-Type': 'application/octet-stream',
      'Content-Length': String(object.size),
      'Cache-Control': 'private, no-store',
    },
  });
}

async function getUserFileInfo(
  request: Request,
  env: FilesEnv,
  repository: D1Repository,
): Promise<Response> {
  const auth = await authenticateHostedRequest(request, env);
  if (auth instanceof Response) return auth;
  const fileId = request.headers.get('x-actual-file-id');
  if (!fileId) return textError(400, 'Single file ID is required');
  if (!isValidFileId(fileId)) return textError(400, 'invalid fileId');
  const file = await getAccessibleFile(repository, auth, fileId, true);
  if (file instanceof Response) return file;
  const access = await repository.listFileAccess(file.id);
  let encryptMeta: unknown = null;
  if (file.encryptionMeta !== null) {
    try {
      encryptMeta = JSON.parse(file.encryptionMeta);
    } catch {
      encryptMeta = null;
    }
  }
  return Response.json({
    status: 'ok',
    data: {
      deleted: 0,
      fileId: file.id,
      groupId: file.currentGroupId,
      name: file.name,
      encryptMeta,
      usersWithAccess: access
        .filter(row => row.owner || row.haveAccess)
        .map(row => ({
          userId: row.userId,
          userName: row.userName,
          displayName: row.displayName,
          owner: row.owner,
        })),
    },
  });
}

async function getUserKey(
  repository: D1Repository,
  auth: HostedPrincipal,
  body: Record<string, unknown>,
): Promise<Response> {
  const fileId = body.fileId;
  if (typeof fileId !== 'string') return textError(400, 'invalid fileId');
  if (!isValidFileId(fileId)) return textError(400, 'invalid fileId');
  const file = await getAccessibleFile(repository, auth, fileId);
  if (file instanceof Response) return file;
  return Response.json({
    status: 'ok',
    data: {
      id: file.encryptionKeyId,
      salt: file.encryptionSalt,
      test: file.encryptionTest,
    },
  });
}

async function userCreateKey(
  repository: D1Repository,
  auth: HostedPrincipal,
  body: Record<string, unknown>,
): Promise<Response> {
  const fileId = body.fileId;
  if (typeof fileId !== 'string' || !isValidFileId(fileId)) {
    return textError(400, 'invalid fileId');
  }
  const file = await getOwnedFile(repository, auth, fileId);
  if (file instanceof Response) return file;
  const keyId = typeof body.keyId === 'string' ? body.keyId : null;
  const keySalt = typeof body.keySalt === 'string' ? body.keySalt : null;
  const testContent =
    typeof body.testContent === 'string' ? body.testContent : null;
  await repository.updateFile(fileId, {
    encryptionKeyId: keyId,
    encryptionSalt: keySalt,
    encryptionTest: testContent,
  });
  return Response.json({ status: 'ok' });
}

async function resetUserFile(
  env: FilesEnv,
  repository: D1Repository,
  auth: HostedPrincipal,
  body: Record<string, unknown>,
): Promise<Response> {
  const fileId = body.fileId;
  if (typeof fileId !== 'string' || !isValidFileId(fileId)) {
    return textError(400, 'invalid fileId');
  }
  const file = await getOwnedFile(repository, auth, fileId);
  if (file instanceof Response) return file;
  await clearSyncGroup(env, file.currentGroupId);
  await repository.updateFile(fileId, { currentGroupId: null });
  return Response.json({ status: 'ok' });
}

async function updateUserFilename(
  repository: D1Repository,
  auth: HostedPrincipal,
  body: Record<string, unknown>,
): Promise<Response> {
  const fileId = body.fileId;
  if (typeof fileId !== 'string' || !isValidFileId(fileId)) {
    return textError(400, 'invalid fileId');
  }
  const file = await getAccessibleFile(repository, auth, fileId);
  if (file instanceof Response) return file;
  if (typeof body.name !== 'string') {
    return textError(400, 'invalid file name');
  }
  await repository.updateFile(fileId, { name: body.name });
  return Response.json({ status: 'ok' });
}

async function deleteUserFile(
  env: FilesEnv,
  repository: D1Repository,
  auth: HostedPrincipal,
  body: Record<string, unknown>,
): Promise<Response> {
  const fileId = body.fileId;
  if (typeof fileId !== 'string' || !fileId) {
    return textError(422, 'fileId-required');
  }
  if (!isValidFileId(fileId)) return textError(400, 'invalid fileId');
  const file = await getOwnedFile(repository, auth, fileId);
  if (file instanceof Response) return file;
  await clearSyncGroup(env, file.currentGroupId);
  await repository.updateFile(fileId, { deleted: true });
  return Response.json({ status: 'ok' });
}

async function getAccessibleFile(
  repository: D1Repository,
  auth: HostedPrincipal,
  fileId: string,
  infoError = false,
): Promise<BudgetFile | Response> {
  const file = await repository.getFile(fileId);
  if (file === null) {
    return infoError
      ? Response.json(
          { status: 'error', reason: 'file-not-found' },
          { status: 400 },
        )
      : textError(400, 'file-not-found');
  }
  if (!(await canAccessFile(repository, auth, file))) {
    return textError(403, 'file-access-not-allowed');
  }
  return file;
}

async function getOwnedFile(
  repository: D1Repository,
  auth: HostedPrincipal,
  fileId: string,
): Promise<BudgetFile | Response> {
  const file = await repository.getFile(fileId);
  if (file === null) return textError(400, 'file-not-found');
  if (!canManageFile(repository, auth, file)) {
    return textError(403, 'file-access-not-allowed');
  }
  return file;
}

function validateUploadedFile(
  groupId: string | null,
  keyId: string | null,
  currentFile: BudgetFile,
): string | null {
  if (groupId !== currentFile.currentGroupId) return 'file-has-reset';
  if (keyId !== currentFile.encryptionKeyId) return 'file-has-new-key';
  return null;
}

function isValidFileId(id: string): boolean {
  return (
    id.length > 0 && id.length <= MAX_FILE_ID_LENGTH && FILE_ID_REGEX.test(id)
  );
}

function isValidGroupId(id: string): boolean {
  return (
    id.length > 0 && id.length <= MAX_FILE_ID_LENGTH && FILE_ID_REGEX.test(id)
  );
}

function uploadLimit(env: FilesEnv): number {
  const configured = Number(env.FILE_UPLOAD_LIMIT_BYTES);
  return Number.isSafeInteger(configured) && configured > 0
    ? configured
    : DEFAULT_UPLOAD_LIMIT;
}

function fileBucket(env: FilesEnv): R2Bucket | null {
  return env.FILES ?? env.SNAPSHOTS ?? null;
}

function fileKey(fileId: string): string {
  return `files/${fileId}.blob`;
}

async function clearSyncGroup(
  env: FilesEnv,
  groupId: string | null,
): Promise<void> {
  if (!groupId || !env.SYNC_GROUPS) return;
  try {
    const stub = env.SYNC_GROUPS.get(env.SYNC_GROUPS.idFromName(groupId));
    await stub.fetch('https://sync-group/', { method: 'DELETE' });
  } catch {
    // File metadata changes still proceed; group cleanup is retried by
    // maintenance if the Durable Object is temporarily unavailable.
  }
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

function textError(status: number, message: string): Response {
  return new Response(message, {
    status,
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'private, no-store',
    },
  });
}
