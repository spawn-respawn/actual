import { fromBinary, SyncRequestSchema } from '@actual-app/crdt';

import {
  authenticateHostedRequest,
  canAccessFile,
  jsonError,
} from '#server/auth/hosted-auth';
import type { HostedAuthEnv } from '#server/auth/hosted-auth';
import { D1Repository } from '#server/d1-repository';

const FILE_ID_REGEX = /^[a-zA-Z0-9_-]+$/;

export type SyncEnv = HostedAuthEnv & {
  DB?: D1Database;
  SYNC_GROUPS?: DurableObjectNamespace;
};

export async function handleSyncProtocol(
  request: Request,
  env: SyncEnv,
  pathname: string,
): Promise<Response | null> {
  if (pathname !== '/sync') return null;
  if (request.method !== 'POST') {
    return new Response(null, { status: 405, headers: { Allow: 'POST' } });
  }
  if (!env.DB) return jsonError(503, 'server-not-configured');
  const auth = await authenticateHostedRequest(request, env);
  if (auth instanceof Response) return auth;

  const requestBytes = new Uint8Array(await request.arrayBuffer());
  let requestPb;
  try {
    requestPb = fromBinary(SyncRequestSchema, requestBytes);
  } catch {
    return Response.json(
      { status: 'error', reason: 'internal-error' },
      { status: 500 },
    );
  }
  if (!requestPb.since) {
    return Response.json(
      {
        details: 'since-required',
        reason: 'unprocessable-entity',
        status: 'error',
      },
      { status: 422 },
    );
  }
  const fileId = requestPb.fileId || null;
  if (!fileId || !FILE_ID_REGEX.test(fileId)) {
    return textError(400, 'invalid fileId');
  }
  const repository = new D1Repository(env.DB);
  const file = await repository.getFile(fileId);
  if (file === null) return textError(400, 'file-not-found');
  if (!(await canAccessFile(repository, auth, file))) {
    return textError(403, 'file-access-not-allowed');
  }
  const groupId = requestPb.groupId || null;
  const keyId = requestPb.keyId || null;
  const validation = validateSyncedFile(groupId, keyId, file);
  if (validation !== null) return textError(400, validation);
  if (!env.SYNC_GROUPS) return jsonError(503, 'sync-not-configured');

  const stub = env.SYNC_GROUPS.get(
    env.SYNC_GROUPS.idFromName(file.currentGroupId ?? groupId ?? fileId),
  );
  return stub.fetch('https://sync-group/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/actual-sync' },
    body: requestBytes,
  });
}

function validateSyncedFile(
  groupId: string | null,
  keyId: string | null,
  file: {
    syncVersion: string | null;
    currentGroupId: string | null;
    encryptionMeta: string | null;
    encryptionKeyId: string | null;
  },
): string | null {
  if (file.syncVersion == null || Number(file.syncVersion) < 2) {
    return 'file-old-version';
  }
  if (file.currentGroupId == null) return 'file-needs-upload';
  let uploadedKeyId: string | null = null;
  if (file.encryptionMeta) {
    try {
      const parsed: unknown = JSON.parse(file.encryptionMeta);
      if (
        parsed !== null &&
        typeof parsed === 'object' &&
        'keyId' in parsed &&
        typeof parsed.keyId === 'string'
      ) {
        uploadedKeyId = parsed.keyId;
      }
    } catch {
      uploadedKeyId = null;
    }
  }
  if (uploadedKeyId !== file.encryptionKeyId) return 'file-key-mismatch';
  if (groupId !== file.currentGroupId) return 'file-has-reset';
  if (keyId !== file.encryptionKeyId) return 'file-has-new-key';
  return null;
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
