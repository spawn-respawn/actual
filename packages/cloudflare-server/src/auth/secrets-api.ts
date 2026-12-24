import { D1Repository } from '#server/d1-repository';

import {
  authenticateHostedRequest,
  canManageFile,
  jsonError,
} from './hosted-auth';

const SECRET_NAMES = new Set([
  'gocardless_secretId',
  'gocardless_secretKey',
  'simplefin_token',
  'simplefin_accessKey',
  'pluggyai_clientId',
  'pluggyai_clientSecret',
  'pluggyai_itemIds',
  'akahu_userToken',
  'akahu_appToken',
  'enablebanking_applicationId',
  'enablebanking_secretKey',
]);

const FILE_ID_REGEX = /^[a-zA-Z0-9_-]{1,256}$/;
const IV_BYTES = 12;
const KEY_BYTES = 32;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

export type SecretsEnv = {
  DB?: D1Database;
  ENVIRONMENT?: string;
  SINGLE_USER_TOKEN?: string;
  SECRET_ENCRYPTION_KEY?: string;
  SECRET_ENCRYPTION_KEYS?: string;
  SECRET_KEY_VERSION?: string | number;
};

type SecretRow = {
  name: string;
  encrypted_value: ArrayBuffer;
  key_version: number;
};

export function isSecretName(value: unknown): value is string {
  return typeof value === 'string' && SECRET_NAMES.has(value);
}

export async function getSecretValue(
  db: D1Database,
  env: SecretsEnv,
  name: string,
  fileId: string | null = null,
): Promise<string | null> {
  if (!isSecretName(name)) return null;
  const row = await db
    .prepare(
      'SELECT name, encrypted_value, key_version FROM secrets WHERE name = ?',
    )
    .bind(secretKey(name, fileId))
    .first<SecretRow>();
  if (row === null) return null;
  try {
    const key = await keyForVersion(env, row.key_version);
    if (key === null) return null;
    const bytes = new Uint8Array(row.encrypted_value);
    if (bytes.length <= IV_BYTES) return null;
    const iv = bytes.slice(0, IV_BYTES);
    const ciphertext = bytes.slice(IV_BYTES);
    const plaintext = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv },
      key,
      ciphertext,
    );
    return decoder.decode(plaintext);
  } catch {
    return null;
  }
}

export async function handleSecretsRequest(
  request: Request,
  env: SecretsEnv,
  pathname: string,
): Promise<Response> {
  if (!env.DB) return jsonError(503, 'server-not-configured');
  const normalized = pathname.replace(/\/+$/, '') || '/';
  const isCollection = normalized === '/secret';
  const name = isCollection ? null : normalized.slice('/secret/'.length);
  if (!isCollection && (!name || name.includes('/'))) {
    return new Response('Not found', { status: 404 });
  }

  if (request.method === 'POST') {
    if (!isCollection) return new Response('Not found', { status: 404 });
    const body = await readJsonObject(request);
    if (body === null) return jsonError(400, 'invalid-request');
    const auth = await authenticateHostedRequest(request, env, {
      bodyToken: body.token,
    });
    if (auth instanceof Response) return auth;
    const repository = new D1Repository(env.DB);
    const secretName = body.name;
    if (!isSecretName(secretName)) {
      return jsonError(400, 'invalid-secret-name', 'Unknown secret name');
    }
    const fileId = request.headers.get('x-actual-file-id');
    if (fileId !== null) {
      const permission = await assertCanManage(repository, auth, fileId);
      if (permission !== null) return permission;
    } else if (auth.kind !== 'legacy-owner' && auth.user.role !== 'ADMIN') {
      return jsonError(
        403,
        'not-admin',
        'You have to be admin to manage global secrets',
      );
    }
    if (typeof body.value !== 'string') {
      return jsonError(400, 'invalid-secret-value', 'Secret value required');
    }
    const encrypted = await encryptSecret(env, body.value);
    if (encrypted === null) {
      return jsonError(
        503,
        'secret-encryption-not-configured',
        'Configure SECRET_ENCRYPTION_KEY(S)',
      );
    }
    await env.DB.prepare(
      `INSERT INTO secrets (name, encrypted_value, key_version)
       VALUES (?, ?, ?)
       ON CONFLICT(name) DO UPDATE SET
         encrypted_value = excluded.encrypted_value,
         key_version = excluded.key_version,
         updated_at = CURRENT_TIMESTAMP`,
    )
      .bind(
        secretKey(secretName, fileId),
        encrypted.value,
        encrypted.keyVersion,
      )
      .run();
    return Response.json({ status: 'ok' });
  }

  if (request.method !== 'GET' && request.method !== 'DELETE') {
    return new Response('Not found', { status: 404 });
  }
  if (!name || !isSecretName(name)) {
    return new Response('key not found', { status: 404 });
  }
  const auth = await authenticateHostedRequest(request, env);
  if (auth instanceof Response) return auth;
  const repository = new D1Repository(env.DB);
  const fileId = request.headers.get('x-actual-file-id');
  if (fileId !== null) {
    const permission = await assertCanManage(repository, auth, fileId);
    if (permission !== null) return permission;
  } else if (auth.kind !== 'legacy-owner' && auth.user.role !== 'ADMIN') {
    return jsonError(
      403,
      'not-admin',
      'You have to be admin to manage global secrets',
    );
  }

  if (request.method === 'DELETE') {
    await env.DB.prepare('DELETE FROM secrets WHERE name = ?')
      .bind(secretKey(name, fileId))
      .run();
    return Response.json({ status: 'ok' });
  }
  const exists = await env.DB.prepare('SELECT 1 FROM secrets WHERE name = ?')
    .bind(secretKey(name, fileId))
    .first();
  if (exists === null) return new Response('key not found', { status: 404 });
  return new Response(null, { status: 204 });
}

async function assertCanManage(
  repository: D1Repository,
  auth: Awaited<ReturnType<typeof authenticateHostedRequest>>,
  fileId: string,
): Promise<Response | null> {
  if (auth instanceof Response) return auth;
  if (!FILE_ID_REGEX.test(fileId)) {
    return jsonError(400, 'invalid-file-id', 'invalid fileId');
  }
  const file = await repository.getFile(fileId);
  if (file === null || !canManageFile(repository, auth, file)) {
    return jsonError(
      403,
      'file-access-denied',
      "You don't have permissions over this file",
    );
  }
  return null;
}

function secretKey(name: string, fileId: string | null): string {
  return fileId === null ? name : `${name}:${fileId}`;
}

async function encryptSecret(
  env: SecretsEnv,
  value: string,
): Promise<{ value: Uint8Array<ArrayBuffer>; keyVersion: number } | null> {
  const active = await activeKey(env);
  if (active === null) return null;
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const ciphertext = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    active.key,
    encoder.encode(value),
  );
  const valueBytes = new Uint8Array(
    new ArrayBuffer(IV_BYTES + ciphertext.byteLength),
  );
  valueBytes.set(iv, 0);
  valueBytes.set(new Uint8Array(ciphertext), IV_BYTES);
  return { value: valueBytes, keyVersion: active.version };
}

async function activeKey(
  env: SecretsEnv,
): Promise<{ key: CryptoKey; version: number } | null> {
  const keys = await loadKeys(env);
  if (keys.size === 0) return null;
  const requested = Number(env.SECRET_KEY_VERSION);
  const version =
    Number.isSafeInteger(requested) && keys.has(requested)
      ? requested
      : Math.max(...keys.keys());
  const material = keys.get(version);
  if (!material) return null;
  return { key: await importKey(material), version };
}

async function keyForVersion(
  env: SecretsEnv,
  version: number,
): Promise<CryptoKey | null> {
  const keys = await loadKeys(env);
  const material = keys.get(version);
  return material ? importKey(material) : null;
}

async function loadKeys(
  env: SecretsEnv,
): Promise<Map<number, Uint8Array<ArrayBuffer>>> {
  const keys = new Map<number, Uint8Array<ArrayBuffer>>();
  if (env.SECRET_ENCRYPTION_KEYS) {
    try {
      const parsed: unknown = JSON.parse(env.SECRET_ENCRYPTION_KEYS);
      if (
        parsed !== null &&
        typeof parsed === 'object' &&
        !Array.isArray(parsed)
      ) {
        for (const [versionText, value] of Object.entries(parsed)) {
          const version = Number(versionText);
          if (
            Number.isSafeInteger(version) &&
            version > 0 &&
            typeof value === 'string'
          ) {
            const material = decodeKey(value);
            if (material !== null) keys.set(version, material);
          }
        }
      }
    } catch {
      // Fall through to single-key configuration.
    }
  }
  if (env.SECRET_ENCRYPTION_KEY) {
    const version = Number(env.SECRET_KEY_VERSION ?? 1);
    if (Number.isSafeInteger(version) && version > 0) {
      const material = decodeKey(env.SECRET_ENCRYPTION_KEY);
      if (material !== null && !keys.has(version)) keys.set(version, material);
    }
  }
  if (
    keys.size === 0 &&
    env.ENVIRONMENT !== 'production' &&
    env.SINGLE_USER_TOKEN
  ) {
    const digest = await crypto.subtle.digest(
      'SHA-256',
      encoder.encode(`actual-local-secrets:${env.SINGLE_USER_TOKEN}`),
    );
    keys.set(1, new Uint8Array(digest));
  }
  return keys;
}

function decodeKey(value: string): Uint8Array<ArrayBuffer> | null {
  try {
    const normalized = value.replaceAll('-', '+').replaceAll('_', '/');
    const binary = atob(
      normalized.padEnd(
        normalized.length + ((4 - (normalized.length % 4)) % 4),
        '=',
      ),
    );
    if (binary.length !== KEY_BYTES) return null;
    const bytes = new Uint8Array(new ArrayBuffer(binary.length));
    for (let index = 0; index < binary.length; index++) {
      bytes[index] = binary.charCodeAt(index);
    }
    return bytes;
  } catch {
    return null;
  }
}

async function importKey(
  material: Uint8Array<ArrayBuffer>,
): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', material, { name: 'AES-GCM' }, false, [
    'encrypt',
    'decrypt',
  ]);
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
