// Miniflare provides this virtual module to Worker test files.
// oxlint-disable-next-line actual/no-extraneous-dependencies
import { env, SELF } from 'cloudflare:test';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { hashSessionToken } from '../src/auth/hosted-auth';
import { D1Repository } from '../src/d1-repository';
import type { Env as WorkerEnv } from '../src/index';

const workerEnv = env as unknown as WorkerEnv;
const origin = 'https://example.com';
const ownerToken = 'owner-session-token';
const memberToken = 'member-session-token';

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
      `CREATE TABLE IF NOT EXISTS auth_methods (
        id TEXT PRIMARY KEY, user_id TEXT NOT NULL, method TEXT NOT NULL,
        credential TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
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
      `CREATE TABLE IF NOT EXISTS file_access (
        file_id TEXT NOT NULL, user_id TEXT NOT NULL,
        PRIMARY KEY (file_id, user_id)
      )`,
    ),
    workerEnv.DB.prepare(
      `CREATE TABLE IF NOT EXISTS budget_snapshots (
        id TEXT PRIMARY KEY, file_id TEXT NOT NULL DEFAULT 'hosted-budget',
        key TEXT NOT NULL UNIQUE, checksum TEXT NOT NULL, revision INTEGER NOT NULL,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      )`,
    ),
    workerEnv.DB.prepare(
      `CREATE TABLE IF NOT EXISTS auth_rate_limits (
        key TEXT PRIMARY KEY, window_start INTEGER NOT NULL,
        attempts INTEGER NOT NULL
      )`,
    ),
  ]);
});

beforeEach(async () => {
  await workerEnv.DB.batch([
    workerEnv.DB.prepare('DELETE FROM auth_rate_limits'),
    workerEnv.DB.prepare('DELETE FROM budget_snapshots'),
    workerEnv.DB.prepare('DELETE FROM file_access'),
    workerEnv.DB.prepare('DELETE FROM budget_files'),
    workerEnv.DB.prepare('DELETE FROM sessions'),
    workerEnv.DB.prepare('DELETE FROM auth_methods'),
    workerEnv.DB.prepare('DELETE FROM users'),
  ]);
  const repository = new D1Repository(workerEnv.DB);
  await repository.createUser({
    id: 'owner',
    userName: 'owner',
    displayName: 'Owner',
    role: 'ADMIN',
    enabled: true,
    owner: true,
  });
  await repository.createUser({
    id: 'member',
    userName: 'member',
    displayName: 'Member',
    role: 'BASIC',
    enabled: true,
  });
  await repository.createSession({
    tokenHash: await hashSessionToken(ownerToken),
    userId: 'owner',
    authMethod: 'password',
    expiresAt: -1,
  });
  await repository.createSession({
    tokenHash: await hashSessionToken(memberToken),
    userId: 'member',
    authMethod: 'password',
    expiresAt: -1,
  });
});

describe('Cloudflare sync file APIs', () => {
  it('uploads, lists, shares, downloads, renames, resets, and deletes files', async () => {
    const repository = new D1Repository(workerEnv.DB);
    const upload = await SELF.fetch(`${origin}/sync/upload-user-file`, {
      method: 'POST',
      headers: {
        'X-ACTUAL-TOKEN': ownerToken,
        'X-ACTUAL-FILE-ID': 'file1',
        'X-ACTUAL-NAME': encodeURIComponent('My Budget'),
        'X-ACTUAL-FORMAT': '2',
        'X-ACTUAL-ENCRYPT-META': JSON.stringify({ keyId: 'key1' }),
      },
      body: new Uint8Array([1, 2, 3, 4]),
    });
    expect(upload.status).toBe(200);
    const { groupId } = (await upload.json()) as { groupId: string };
    expect(groupId).toMatch(/^[0-9a-f-]{36}$/);

    const createdKey = await postJson('/sync/user-create-key', ownerToken, {
      fileId: 'file1',
      keyId: 'key1',
      keySalt: 'salt1',
      testContent: 'test1',
    });
    expect(createdKey.status).toBe(200);
    const key = await postJson('/sync/user-get-key', ownerToken, {
      fileId: 'file1',
    });
    await expect(key.json()).resolves.toEqual({
      status: 'ok',
      data: { id: 'key1', salt: 'salt1', test: 'test1' },
    });

    const reupload = await SELF.fetch(`${origin}/sync/upload-user-file`, {
      method: 'POST',
      headers: {
        'X-ACTUAL-TOKEN': ownerToken,
        'X-ACTUAL-FILE-ID': 'file1',
        'X-ACTUAL-GROUP-ID': groupId,
        'X-ACTUAL-NAME': encodeURIComponent('My Budget Updated'),
        'X-ACTUAL-FORMAT': '2',
        'X-ACTUAL-ENCRYPT-META': JSON.stringify({ keyId: 'key1' }),
      },
      body: new Uint8Array([5, 6, 7]),
    });
    expect(reupload.status).toBe(200);
    await expect(reupload.json()).resolves.toEqual({
      status: 'ok',
      groupId,
    });

    const ownerList = await SELF.fetch(`${origin}/sync/list-user-files`, {
      headers: { 'X-ACTUAL-TOKEN': ownerToken },
    });
    expect(ownerList.status).toBe(200);
    await expect(ownerList.json()).resolves.toEqual({
      status: 'ok',
      data: [
        expect.objectContaining({
          fileId: 'file1',
          groupId,
          name: 'My Budget Updated',
          encryptKeyId: 'key1',
          owner: 'owner',
        }),
      ],
    });

    const memberList = await SELF.fetch(`${origin}/sync/list-user-files`, {
      headers: { 'X-ACTUAL-TOKEN': memberToken },
    });
    await expect(memberList.json()).resolves.toEqual({
      status: 'ok',
      data: [],
    });
    const deniedDownload = await SELF.fetch(
      `${origin}/sync/download-user-file`,
      {
        headers: {
          'X-ACTUAL-TOKEN': memberToken,
          'X-ACTUAL-FILE-ID': 'file1',
        },
      },
    );
    expect(deniedDownload.status).toBe(403);
    await expect(deniedDownload.text()).resolves.toBe(
      'file-access-not-allowed',
    );

    await repository.grantFileAccess('file1', 'member');
    const sharedList = await SELF.fetch(`${origin}/sync/list-user-files`, {
      headers: { 'X-ACTUAL-TOKEN': memberToken },
    });
    await expect(sharedList.json()).resolves.toEqual({
      status: 'ok',
      data: [expect.objectContaining({ fileId: 'file1' })],
    });
    const download = await SELF.fetch(`${origin}/sync/download-user-file`, {
      headers: {
        'X-ACTUAL-TOKEN': memberToken,
        'X-ACTUAL-FILE-ID': 'file1',
      },
    });
    expect(download.status).toBe(200);
    expect(new Uint8Array(await download.arrayBuffer())).toEqual(
      new Uint8Array([5, 6, 7]),
    );

    const renamed = await postJson('/sync/update-user-filename', ownerToken, {
      fileId: 'file1',
      name: 'Renamed Budget',
    });
    expect(renamed.status).toBe(200);
    const info = await SELF.fetch(`${origin}/sync/get-user-file-info`, {
      headers: {
        'X-ACTUAL-TOKEN': memberToken,
        'X-ACTUAL-FILE-ID': 'file1',
      },
    });
    await expect(info.json()).resolves.toEqual({
      status: 'ok',
      data: expect.objectContaining({
        fileId: 'file1',
        groupId,
        name: 'Renamed Budget',
        encryptMeta: { keyId: 'key1' },
      }),
    });

    const memberDelete = await postJson('/sync/delete-user-file', memberToken, {
      fileId: 'file1',
    });
    expect(memberDelete.status).toBe(403);
    await expect(memberDelete.text()).resolves.toBe('file-access-not-allowed');

    const reset = await postJson('/sync/reset-user-file', ownerToken, {
      fileId: 'file1',
    });
    expect(reset.status).toBe(200);
    await expect(repository.getFile('file1')).resolves.toEqual(
      expect.objectContaining({ currentGroupId: null }),
    );

    const wrongGroup = await SELF.fetch(`${origin}/sync/upload-user-file`, {
      method: 'POST',
      headers: {
        'X-ACTUAL-TOKEN': ownerToken,
        'X-ACTUAL-FILE-ID': 'file1',
        'X-ACTUAL-GROUP-ID': groupId,
        'X-ACTUAL-NAME': encodeURIComponent('My Budget'),
        'X-ACTUAL-FORMAT': '2',
      },
      body: new Uint8Array([1]),
    });
    expect(wrongGroup.status).toBe(400);
    await expect(wrongGroup.text()).resolves.toBe('file-has-reset');

    const deleted = await postJson('/sync/delete-user-file', ownerToken, {
      fileId: 'file1',
    });
    expect(deleted.status).toBe(200);
    await expect(repository.getFile('file1')).resolves.toBeNull();
    const afterDelete = await SELF.fetch(`${origin}/sync/get-user-file-info`, {
      headers: {
        'X-ACTUAL-TOKEN': ownerToken,
        'X-ACTUAL-FILE-ID': 'file1',
      },
    });
    expect(afterDelete.status).toBe(400);
  });

  it('validates file ids, names, and key changes', async () => {
    const invalidId = await SELF.fetch(`${origin}/sync/download-user-file`, {
      headers: {
        'X-ACTUAL-TOKEN': ownerToken,
        'X-ACTUAL-FILE-ID': 'invalid id!',
      },
    });
    expect(invalidId.status).toBe(400);
    await expect(invalidId.text()).resolves.toBe('invalid fileId');

    const missingName = await SELF.fetch(`${origin}/sync/upload-user-file`, {
      method: 'POST',
      headers: {
        'X-ACTUAL-TOKEN': ownerToken,
        'X-ACTUAL-FILE-ID': 'file2',
      },
      body: new Uint8Array([1]),
    });
    expect(missingName.status).toBe(400);
    await expect(missingName.text()).resolves.toBe(
      'single x-actual-name is required',
    );

    const upload = await SELF.fetch(`${origin}/sync/upload-user-file`, {
      method: 'POST',
      headers: {
        'X-ACTUAL-TOKEN': ownerToken,
        'X-ACTUAL-FILE-ID': 'file2',
        'X-ACTUAL-NAME': encodeURIComponent('Budget'),
        'X-ACTUAL-FORMAT': '2',
      },
      body: new Uint8Array([1]),
    });
    const { groupId } = (await upload.json()) as { groupId: string };
    const wrongKey = await SELF.fetch(`${origin}/sync/upload-user-file`, {
      method: 'POST',
      headers: {
        'X-ACTUAL-TOKEN': ownerToken,
        'X-ACTUAL-FILE-ID': 'file2',
        'X-ACTUAL-GROUP-ID': groupId,
        'X-ACTUAL-NAME': encodeURIComponent('Budget'),
        'X-ACTUAL-FORMAT': '2',
        'X-ACTUAL-ENCRYPT-META': JSON.stringify({ keyId: 'other-key' }),
      },
      body: new Uint8Array([1]),
    });
    expect(wrongKey.status).toBe(400);
    await expect(wrongKey.text()).resolves.toBe('file-has-new-key');
  });

  it('enforces hosted budget ACLs for persisted users', async () => {
    await new D1Repository(workerEnv.DB).createFile({
      id: 'hosted-budget',
      ownerId: 'owner',
      name: 'Hosted Budget',
    });
    const denied = await SELF.fetch(`${origin}/budget/snapshot/list`, {
      headers: { 'X-ACTUAL-TOKEN': memberToken },
    });
    expect(denied.status).toBe(403);
    await new D1Repository(workerEnv.DB).grantFileAccess(
      'hosted-budget',
      'member',
    );
    const allowed = await SELF.fetch(`${origin}/budget/snapshot/list`, {
      headers: { 'X-ACTUAL-TOKEN': memberToken },
    });
    expect(allowed.status).toBe(200);
  });
});

async function postJson(
  path: string,
  token: string,
  body: Record<string, unknown>,
): Promise<Response> {
  return SELF.fetch(`${origin}${path}`, {
    method: 'POST',
    headers: {
      'X-ACTUAL-TOKEN': token,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });
}
