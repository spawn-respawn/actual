// Miniflare provides this virtual module to Worker test files.
// oxlint-disable-next-line actual/no-extraneous-dependencies
import { env, SELF } from 'cloudflare:test';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { hashSessionToken } from '../src/auth/hosted-auth';
import { D1Repository } from '../src/d1-repository';
import type { Env as WorkerEnv } from '../src/index';

const workerEnv = env as unknown as WorkerEnv;
const origin = 'https://example.com';
const adminToken = 'admin-token';
const basicToken = 'basic-token';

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
      `CREATE TABLE IF NOT EXISTS file_access (
        file_id TEXT NOT NULL, user_id TEXT NOT NULL,
        PRIMARY KEY (file_id, user_id)
      )`,
    ),
  ]);
});

beforeEach(async () => {
  await workerEnv.DB.batch([
    workerEnv.DB.prepare('DELETE FROM file_access'),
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
    workerEnv.DB.prepare(
      `INSERT INTO budget_files (id, name, owner_id)
       VALUES ('file1', 'Budget', 'admin')`,
    ),
  ]);
});

describe('Cloudflare admin API', () => {
  it('manages users, access, ownership, and session revocation', async () => {
    const ownerCreated = await SELF.fetch(`${origin}/admin/owner-created`);
    await expect(ownerCreated.json()).resolves.toBe(true);

    const users = await SELF.fetch(`${origin}/admin/users`, {
      headers: { 'X-ACTUAL-TOKEN': basicToken },
    });
    expect(users.status).toBe(200);
    await expect(users.json()).resolves.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'admin', owner: true }),
        expect.objectContaining({ id: 'basic', enabled: true }),
      ]),
    );

    const deniedCreate = await postAdmin('/admin/users', basicToken, {
      userName: 'third',
      role: 'BASIC',
      enabled: true,
    });
    expect(deniedCreate.status).toBe(403);

    const created = await postAdmin('/admin/users', adminToken, {
      userName: 'third',
      displayName: 'Third',
      role: 'BASIC',
      enabled: true,
    });
    expect(created.status).toBe(200);
    const thirdId = ((await created.json()) as { data: { id: string } }).data
      .id;
    const duplicate = await postAdmin('/admin/users', adminToken, {
      userName: 'third',
      role: 'BASIC',
      enabled: true,
    });
    expect(duplicate.status).toBe(400);
    await expect(duplicate.json()).resolves.toMatchObject({
      reason: 'user-already-exists',
    });

    const patched = await SELF.fetch(`${origin}/admin/users`, {
      method: 'PATCH',
      headers: {
        'X-ACTUAL-TOKEN': adminToken,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        id: thirdId,
        userName: 'third',
        displayName: 'Renamed',
        role: 'ADMIN',
        enabled: true,
      }),
    });
    expect(patched.status).toBe(200);

    const grant = await postAdmin('/admin/access', adminToken, {
      fileId: 'file1',
      userId: thirdId,
    });
    expect(grant.status).toBe(200);
    const duplicateGrant = await postAdmin('/admin/access', adminToken, {
      fileId: 'file1',
      userId: thirdId,
    });
    expect(duplicateGrant.status).toBe(400);

    const accessUsers = await SELF.fetch(
      `${origin}/admin/access/users?fileId=file1`,
      { headers: { 'X-ACTUAL-TOKEN': adminToken } },
    );
    await expect(accessUsers.json()).resolves.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ userId: thirdId, haveAccess: 1 }),
      ]),
    );

    const revoke = await SELF.fetch(`${origin}/admin/access?fileId=file1`, {
      method: 'DELETE',
      headers: {
        'X-ACTUAL-TOKEN': adminToken,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ ids: [thirdId] }),
    });
    expect(revoke.status).toBe(200);

    const transfer = await postAdmin(
      '/admin/access/transfer-ownership',
      adminToken,
      { fileId: 'file1', newUserId: 'basic' },
    );
    expect(transfer.status).toBe(200);
    await expect(
      new D1Repository(workerEnv.DB).getFile('file1'),
    ).resolves.toEqual(expect.objectContaining({ ownerId: 'basic' }));

    const deleted = await SELF.fetch(`${origin}/admin/users`, {
      method: 'DELETE',
      headers: {
        'X-ACTUAL-TOKEN': adminToken,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ ids: [thirdId] }),
    });
    expect(deleted.status).toBe(200);
    await expect(
      new D1Repository(workerEnv.DB).getUser(thirdId),
    ).resolves.toBeNull();
  });
});

async function postAdmin(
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
