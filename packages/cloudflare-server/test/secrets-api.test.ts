// Miniflare provides this virtual module to Worker test files.
// oxlint-disable-next-line actual/no-extraneous-dependencies
import { env } from 'cloudflare:test';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { hashSessionToken } from '../src/auth/hosted-auth';
import { getSecretValue, handleSecretsRequest } from '../src/auth/secrets-api';
import type { SecretsEnv } from '../src/auth/secrets-api';
import { D1Repository } from '../src/d1-repository';
import type { Env as WorkerEnv } from '../src/index';

const workerEnv = env as unknown as WorkerEnv;
const adminToken = 'admin-secret-token';
const basicToken = 'basic-secret-token';
const key1 = encodeKey(1);
const key2 = encodeKey(2);
const secretEnv: SecretsEnv = {
  ...workerEnv,
  SECRET_ENCRYPTION_KEYS: JSON.stringify({ 1: key1, 2: key2 }),
  SECRET_KEY_VERSION: 2,
};

beforeAll(async () => {
  await workerEnv.DB.batch([
    workerEnv.DB.prepare(
      `CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY, user_name TEXT NOT NULL UNIQUE,
        display_name TEXT NOT NULL DEFAULT '',
        role TEXT NOT NULL DEFAULT 'BASIC', enabled INTEGER NOT NULL DEFAULT 1,
        owner INTEGER NOT NULL DEFAULT 0
      )`,
    ),
    workerEnv.DB.prepare(
      `CREATE TABLE IF NOT EXISTS sessions (
        token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL,
        auth_method TEXT NOT NULL, expires_at INTEGER NOT NULL
      )`,
    ),
    workerEnv.DB.prepare(
      `CREATE TABLE IF NOT EXISTS budget_files (
        id TEXT PRIMARY KEY, current_group_id TEXT,
        lifecycle_revision INTEGER NOT NULL DEFAULT 0,
        snapshot_revision INTEGER NOT NULL DEFAULT 0,
        snapshot_key TEXT, snapshot_checksum TEXT, sync_version INTEGER,
        encryption_meta TEXT, encryption_key_id TEXT, encryption_salt TEXT,
        encryption_test TEXT, name TEXT, owner_id TEXT, deleted_at TEXT,
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      )`,
    ),
    workerEnv.DB.prepare(
      `CREATE TABLE IF NOT EXISTS secrets (
        name TEXT PRIMARY KEY, encrypted_value BLOB NOT NULL,
        key_version INTEGER NOT NULL,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      )`,
    ),
  ]);
});

beforeEach(async () => {
  await workerEnv.DB.batch([
    workerEnv.DB.prepare('DELETE FROM secrets'),
    workerEnv.DB.prepare('DELETE FROM budget_files'),
    workerEnv.DB.prepare('DELETE FROM sessions'),
    workerEnv.DB.prepare('DELETE FROM users'),
    workerEnv.DB.prepare(
      `INSERT INTO users (id, user_name, display_name, role, enabled, owner)
       VALUES ('admin', 'admin', 'Admin', 'ADMIN', 1, 1),
              ('basic', 'basic', 'Basic', 'BASIC', 1, 0)`,
    ),
    workerEnv.DB.prepare(
      `INSERT INTO sessions (token_hash, user_id, auth_method, expires_at)
       VALUES (?, 'admin', 'password', -1), (?, 'basic', 'password', -1)`,
    ).bind(
      await hashSessionToken(adminToken),
      await hashSessionToken(basicToken),
    ),
  ]);
  const repository = new D1Repository(workerEnv.DB);
  await repository.createFile({
    id: 'admin-file',
    ownerId: 'admin',
    name: 'A',
  });
  await repository.createFile({
    id: 'basic-file',
    ownerId: 'basic',
    name: 'B',
  });
});

describe('encrypted secret management', () => {
  it('encrypts, versions, reads, and deletes global and per-file secrets', async () => {
    const set = await request('/secret', adminToken, {
      name: 'simplefin_token',
      value: 'super-secret-value',
    });
    expect(set.status).toBe(200);
    const row = await workerEnv.DB.prepare(
      "SELECT encrypted_value, key_version FROM secrets WHERE name = 'simplefin_token'",
    ).first<{ encrypted_value: ArrayBuffer; key_version: number }>();
    expect(row?.key_version).toBe(2);
    expect(
      new TextDecoder().decode(
        new Uint8Array(row?.encrypted_value ?? new ArrayBuffer(0)),
      ),
    ).not.toContain('super-secret-value');
    await expect(
      getSecretValue(workerEnv.DB, secretEnv, 'simplefin_token'),
    ).resolves.toBe('super-secret-value');

    const check = await fetchRequest(
      'https://example.com/secret/simplefin_token',
      'GET',
      adminToken,
    );
    expect(check.status).toBe(204);
    const missing = await fetchRequest(
      'https://example.com/secret/simplefin_accessKey',
      'GET',
      adminToken,
    );
    expect(missing.status).toBe(404);
    const basicGlobal = await fetchRequest(
      'https://example.com/secret/simplefin_token',
      'GET',
      basicToken,
    );
    expect(basicGlobal.status).toBe(403);
    await expect(basicGlobal.json()).resolves.toMatchObject({
      reason: 'not-admin',
    });

    const perFile = await handlerRequest(
      '/secret',
      adminToken,
      { name: 'simplefin_token', value: 'file-secret' },
      { 'X-ACTUAL-FILE-ID': 'admin-file' },
    );
    expect(perFile.status).toBe(200);
    await expect(
      getSecretValue(workerEnv.DB, secretEnv, 'simplefin_token', 'admin-file'),
    ).resolves.toBe('file-secret');
    const fileGet = await fetchRequest(
      'https://example.com/secret/simplefin_token',
      'GET',
      adminToken,
      { 'X-ACTUAL-FILE-ID': 'admin-file' },
    );
    expect(fileGet.status).toBe(204);
    const deniedFile = await handlerRequest(
      '/secret',
      basicToken,
      { name: 'simplefin_token', value: 'nope' },
      { 'X-ACTUAL-FILE-ID': 'admin-file' },
    );
    expect(deniedFile.status).toBe(403);
    const badFileId = await handlerRequest(
      '/secret',
      adminToken,
      { name: 'simplefin_token', value: 'nope' },
      { 'X-ACTUAL-FILE-ID': 'bad id!' },
    );
    expect(badFileId.status).toBe(400);
    await expect(badFileId.json()).resolves.toMatchObject({
      reason: 'invalid-file-id',
    });
    const ownerFile = await handlerRequest(
      '/secret',
      basicToken,
      { name: 'simplefin_token', value: 'owner-secret' },
      { 'X-ACTUAL-FILE-ID': 'basic-file' },
    );
    expect(ownerFile.status).toBe(200);

    const invalidName = await handlerRequest('/secret', adminToken, {
      name: 'not_a_secret',
      value: 'x',
    });
    expect(invalidName.status).toBe(400);
    await expect(invalidName.json()).resolves.toMatchObject({
      reason: 'invalid-secret-name',
    });

    const deleted = await fetchRequest(
      'https://example.com/secret/simplefin_token',
      'DELETE',
      adminToken,
    );
    expect(deleted.status).toBe(200);
    await expect(
      getSecretValue(workerEnv.DB, secretEnv, 'simplefin_token'),
    ).resolves.toBeNull();
  });

  it('keeps old key versions readable after configuring a newer key', async () => {
    const oldEnv: SecretsEnv = {
      ...workerEnv,
      SECRET_ENCRYPTION_KEYS: JSON.stringify({ 1: key1, 2: key2 }),
      SECRET_KEY_VERSION: 1,
    };
    const response = await handlerRequest(
      '/secret',
      adminToken,
      { name: 'simplefin_token', value: 'old-key-secret' },
      {},
      oldEnv,
    );
    expect(response.status).toBe(200);
    await expect(
      getSecretValue(workerEnv.DB, secretEnv, 'simplefin_token'),
    ).resolves.toBe('old-key-secret');
    const row = await workerEnv.DB.prepare(
      "SELECT key_version FROM secrets WHERE name = 'simplefin_token'",
    ).first<{ key_version: number }>();
    expect(row?.key_version).toBe(1);
  });
});

async function request(
  path: string,
  token: string,
  body: Record<string, unknown>,
  headers: Record<string, string> = {},
): Promise<Response> {
  return handlerRequest(path, token, body, headers);
}

async function handlerRequest(
  path: string,
  token: string,
  body: Record<string, unknown>,
  headers: Record<string, string> = {},
  envOverride: SecretsEnv = secretEnv,
): Promise<Response> {
  return handleSecretsRequest(
    new Request(`https://example.com${path}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-ACTUAL-TOKEN': token,
        ...headers,
      },
      body: JSON.stringify(body),
    }),
    envOverride,
    path,
  );
}

async function fetchRequest(
  url: string,
  method: string,
  token: string,
  headers: Record<string, string> = {},
): Promise<Response> {
  return handleSecretsRequest(
    new Request(url, {
      method,
      headers: { 'X-ACTUAL-TOKEN': token, ...headers },
    }),
    secretEnv,
    new URL(url).pathname,
  );
}

function encodeKey(byte: number): string {
  const bytes = new Uint8Array(32).fill(byte);
  let binary = '';
  for (const value of bytes) binary += String.fromCharCode(value);
  return btoa(binary);
}
