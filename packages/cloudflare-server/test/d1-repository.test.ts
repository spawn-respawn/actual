// Miniflare provides this virtual module to Worker test files.
// oxlint-disable-next-line actual/no-extraneous-dependencies
import { env } from 'cloudflare:test';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { D1Repository } from '../src/d1-repository';
import type { Env as WorkerEnv } from '../src/index';

// cloudflare:test cannot infer bindings from wrangler.jsonc until generated
// Worker types are introduced. Miniflare supplies the same runtime binding.
const workerEnv = env as unknown as WorkerEnv;

describe('D1Repository', () => {
  let repository: D1Repository;

  beforeAll(async () => {
    await workerEnv.DB.batch([
      workerEnv.DB.prepare(
        'CREATE TABLE users (id TEXT PRIMARY KEY, user_name TEXT NOT NULL UNIQUE, display_name TEXT NOT NULL, role TEXT NOT NULL, enabled INTEGER NOT NULL, owner INTEGER NOT NULL)',
      ),
      workerEnv.DB.prepare(
        'CREATE TABLE auth_methods (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, method TEXT NOT NULL, credential TEXT NOT NULL)',
      ),
      workerEnv.DB.prepare(
        'CREATE TABLE sessions (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, auth_method TEXT NOT NULL, expires_at INTEGER NOT NULL)',
      ),
      workerEnv.DB.prepare(
        'CREATE TABLE budget_files (id TEXT PRIMARY KEY, current_group_id TEXT, lifecycle_revision INTEGER NOT NULL DEFAULT 0, snapshot_revision INTEGER NOT NULL DEFAULT 0, snapshot_key TEXT, snapshot_checksum TEXT, sync_version INTEGER, encryption_meta TEXT, encryption_key_id TEXT, encryption_salt TEXT, encryption_test TEXT, name TEXT, owner_id TEXT, deleted_at TEXT, updated_at TEXT)',
      ),
      workerEnv.DB.prepare(
        'CREATE TABLE file_access (file_id TEXT NOT NULL, user_id TEXT NOT NULL, PRIMARY KEY (file_id, user_id))',
      ),
      workerEnv.DB.prepare(
        'CREATE TABLE server_prefs (key TEXT PRIMARY KEY, value TEXT, updated_at TEXT)',
      ),
    ]);
  });

  beforeEach(async () => {
    await workerEnv.DB.exec(
      'DELETE FROM file_access; DELETE FROM sessions; DELETE FROM auth_methods; DELETE FROM budget_files; DELETE FROM users; DELETE FROM server_prefs;',
    );
    repository = new D1Repository(workerEnv.DB);
  });

  it('limits a basic user to owned and shared active files', async () => {
    await repository.createUser({
      id: 'owner',
      userName: 'owner',
      displayName: 'Owner',
      role: 'ADMIN',
    });
    await repository.createUser({
      id: 'member',
      userName: 'member',
      displayName: 'Member',
    });
    await repository.createFile({
      id: 'owned',
      ownerId: 'member',
      name: 'Owned',
    });
    await repository.createFile({
      id: 'shared',
      ownerId: 'owner',
      name: 'Shared',
    });
    await repository.createFile({
      id: 'deleted',
      ownerId: 'owner',
      name: 'Deleted',
      deleted: true,
    });
    await repository.grantFileAccess('shared', 'member');
    await repository.grantFileAccess('deleted', 'member');

    await expect(repository.listAccessibleFiles('member')).resolves.toEqual([
      expect.objectContaining({ id: 'owned' }),
      expect.objectContaining({ id: 'shared' }),
    ]);
    await expect(repository.listAccessibleFiles('owner')).resolves.toEqual([
      expect.objectContaining({ id: 'owned' }),
      expect.objectContaining({ id: 'shared' }),
    ]);
    await expect(repository.hasFileAccess('owned', 'member')).resolves.toBe(
      true,
    );
    await expect(repository.hasFileAccess('shared', 'member')).resolves.toBe(
      true,
    );
    await expect(repository.hasFileAccess('owned', 'owner')).resolves.toBe(
      true,
    );

    await repository.revokeFileAccess('shared', 'member');
    await expect(repository.hasFileAccess('shared', 'member')).resolves.toBe(
      false,
    );
  });

  it('invalidates disabled and expired sessions', async () => {
    await repository.createUser({
      id: 'member',
      userName: 'member',
      displayName: 'Member',
    });
    await repository.createSession({
      tokenHash: 'valid',
      userId: 'member',
      authMethod: 'password',
      expiresAt: -1,
    });
    await repository.createSession({
      tokenHash: 'expired',
      userId: 'member',
      authMethod: 'password',
      expiresAt: 1,
    });

    await expect(repository.getValidSession('valid', 100)).resolves.toEqual(
      expect.objectContaining({ userId: 'member', tokenHash: 'valid' }),
    );
    await expect(
      repository.getValidSession('expired', 100),
    ).resolves.toBeNull();

    await repository.updateUser('member', { enabled: false });
    await expect(repository.getValidSession('valid', 100)).resolves.toBeNull();
  });

  it('transfers files and revokes sessions and access before deleting a user', async () => {
    await repository.createUser({
      id: 'owner',
      userName: 'owner',
      displayName: 'Owner',
      owner: true,
    });
    await repository.createUser({
      id: 'member',
      userName: 'member',
      displayName: 'Member',
    });
    await repository.createFile({
      id: 'file',
      ownerId: 'member',
      name: 'File',
      syncVersion: 'legacy-version',
    });
    await repository.createSession({
      tokenHash: 'session',
      userId: 'member',
      authMethod: 'password',
      expiresAt: -1,
    });
    await repository.grantFileAccess('file', 'member');

    await repository.transferAllFileOwnership('member', 'owner');
    await expect(repository.deleteUser('member')).resolves.toBe(true);
    await expect(repository.getFile('file')).resolves.toEqual(
      expect.objectContaining({
        ownerId: 'owner',
        syncVersion: 'legacy-version',
      }),
    );
    await expect(
      repository.getValidSession('session', 100),
    ).resolves.toBeNull();
    await expect(repository.deleteUser('owner')).resolves.toBe(false);
    await expect(repository.getOwnerCount()).resolves.toBe(1);
    await expect(
      repository.transferFileOwnership('file', 'missing'),
    ).rejects.toThrow('New owner not found');
  });

  it('updates file metadata while hiding soft-deleted files from public reads', async () => {
    await repository.createUser({
      id: 'owner',
      userName: 'owner',
      displayName: 'Owner',
    });
    await repository.createFile({ id: 'file', ownerId: 'owner', name: 'Old' });

    await expect(
      repository.updateFile('file', {
        currentGroupId: 'group',
        encryptionKeyId: 'key',
        name: 'New',
      }),
    ).resolves.toEqual(
      expect.objectContaining({
        currentGroupId: 'group',
        encryptionKeyId: 'key',
        name: 'New',
      }),
    );
    await repository.updateFile('file', { deleted: true });

    await expect(repository.getFile('file')).resolves.toBeNull();
    await expect(repository.getRawFile('file')).resolves.toEqual(
      expect.objectContaining({ deleted: true }),
    );
  });

  it('lists access for every enabled named user and preserves preferences', async () => {
    await repository.createUser({
      id: 'owner',
      userName: 'owner',
      displayName: 'Owner',
    });
    await repository.createUser({
      id: 'member',
      userName: 'member',
      displayName: 'Member',
    });
    await repository.createUser({
      id: 'disabled',
      userName: 'disabled',
      displayName: 'Disabled',
      enabled: false,
    });
    await repository.createFile({ id: 'file', ownerId: 'owner', name: 'File' });
    await repository.grantFileAccess('file', 'member');
    await repository.setServerPrefs({ days: '30', mode: 'strict' });
    await repository.setServerPrefs({ days: '60' });

    await expect(repository.listFileAccess('file')).resolves.toEqual([
      {
        userId: 'member',
        userName: 'member',
        displayName: 'Member',
        haveAccess: true,
        owner: false,
      },
      {
        userId: 'owner',
        userName: 'owner',
        displayName: 'Owner',
        haveAccess: false,
        owner: true,
      },
    ]);
    await expect(repository.getServerPrefs()).resolves.toEqual({
      days: '60',
      mode: 'strict',
    });
  });
});
