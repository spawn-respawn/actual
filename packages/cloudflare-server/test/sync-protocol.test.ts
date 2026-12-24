import {
  create,
  fromBinary,
  MessageEnvelopeSchema,
  SyncRequestSchema,
  SyncResponseSchema,
  Timestamp,
  toBinary,
} from '@actual-app/crdt';
// Miniflare provides this virtual module to Worker test files.
// oxlint-disable-next-line actual/no-extraneous-dependencies
import { env, SELF } from 'cloudflare:test';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { hashSessionToken } from '../src/auth/hosted-auth';
import type { Env as WorkerEnv } from '../src/index';

const workerEnv = env as unknown as WorkerEnv;
const origin = 'https://example.com';
const ownerToken = 'owner-session-token';

beforeAll(async () => {
  await workerEnv.DB.batch([
    workerEnv.DB.prepare(
      `CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY, user_name TEXT NOT NULL UNIQUE,
        display_name TEXT NOT NULL DEFAULT '', role TEXT NOT NULL DEFAULT 'BASIC',
        enabled INTEGER NOT NULL DEFAULT 1, owner INTEGER NOT NULL DEFAULT 0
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
       VALUES ('owner', 'owner', 'Owner', 'ADMIN', 1, 1),
              ('member', 'member', 'Member', 'BASIC', 1, 0)`,
    ),
    workerEnv.DB.prepare(
      `INSERT INTO sessions (token_hash, user_id, auth_method, expires_at)
       VALUES (?, 'owner', 'password', -1)`,
    ).bind(await hashSessionToken(ownerToken)),
    workerEnv.DB.prepare(
      `INSERT INTO budget_files
       (id, current_group_id, sync_version, encryption_meta, encryption_key_id,
        name, owner_id)
       VALUES ('file1', 'group-1', 2, ?, 'key1', 'Budget', 'owner')`,
    ).bind(JSON.stringify({ keyId: 'key1' })),
  ]);
});

describe('Cloudflare /sync protocol', () => {
  it('syncs messages through a per-group Durable Object with Merkle state', async () => {
    const ts1 = new Timestamp(1565374471903, 0, 'client1').toString();
    const ts2 = new Timestamp(1565374471904, 0, 'client1').toString();
    const content1 = new TextEncoder().encode('message-one');
    const content2 = new TextEncoder().encode('message-two');

    const first = await syncRequest({
      fileId: 'file1',
      groupId: 'group-1',
      keyId: 'key1',
      since: '0',
      messages: [
        create(MessageEnvelopeSchema, {
          timestamp: ts1,
          isEncrypted: false,
          content: content1,
        }),
      ],
    });
    expect(first.status).toBe(200);
    expect(first.headers.get('Content-Type')).toBe('application/actual-sync');
    expect(first.headers.get('X-ACTUAL-SYNC-METHOD')).toBe('simple');
    const firstResponse = fromBinary(
      SyncResponseSchema,
      new Uint8Array(await first.arrayBuffer()),
    );
    expect(firstResponse.messages).toHaveLength(0);
    expect(JSON.parse(firstResponse.merkle)).toEqual(expect.any(Object));

    const duplicate = await syncRequest({
      fileId: 'file1',
      groupId: 'group-1',
      keyId: 'key1',
      since: '0',
      messages: [
        create(MessageEnvelopeSchema, {
          timestamp: ts1,
          isEncrypted: false,
          content: content1,
        }),
      ],
    });
    const duplicateResponse = fromBinary(
      SyncResponseSchema,
      new Uint8Array(await duplicate.arrayBuffer()),
    );
    expect(duplicateResponse.merkle).toBe(firstResponse.merkle);
    expect(duplicateResponse.messages).toHaveLength(1);
    expect(duplicateResponse.messages[0]?.timestamp).toBe(ts1);
    expect(duplicateResponse.messages[0]?.content).toEqual(content1);

    const second = await syncRequest({
      fileId: 'file1',
      groupId: 'group-1',
      keyId: 'key1',
      since: ts1,
      messages: [
        create(MessageEnvelopeSchema, {
          timestamp: ts2,
          isEncrypted: true,
          content: content2,
        }),
      ],
    });
    const secondResponse = fromBinary(
      SyncResponseSchema,
      new Uint8Array(await second.arrayBuffer()),
    );
    expect(secondResponse.merkle).not.toBe(firstResponse.merkle);
    expect(secondResponse.messages).toHaveLength(0);

    const pull = await syncRequest({
      fileId: 'file1',
      groupId: 'group-1',
      keyId: 'key1',
      since: ts1,
      messages: [],
    });
    const pullResponse = fromBinary(
      SyncResponseSchema,
      new Uint8Array(await pull.arrayBuffer()),
    );
    expect(pullResponse.messages).toHaveLength(1);
    expect(pullResponse.messages[0]?.timestamp).toBe(ts2);
    expect(pullResponse.messages[0]?.isEncrypted).toBe(true);
    expect(pullResponse.messages[0]?.content).toEqual(content2);
  });

  it('validates auth, file access, group, and key state', async () => {
    const baseRequest = {
      fileId: 'file1',
      groupId: 'group-1',
      keyId: 'key1',
      since: '0',
      messages: [],
    };
    const noAuth = await syncRequest(baseRequest, null);
    expect(noAuth.status).toBe(401);

    const memberToken = 'member-session-token';
    await workerEnv.DB.prepare(
      `INSERT INTO sessions (token_hash, user_id, auth_method, expires_at)
       VALUES (?, 'member', 'password', -1)`,
    )
      .bind(await hashSessionToken(memberToken))
      .run();
    const denied = await syncRequest(baseRequest, memberToken);
    expect(denied.status).toBe(403);
    await expect(denied.text()).resolves.toBe('file-access-not-allowed');

    const missingSince = await syncRequest({ ...baseRequest, since: '' });
    expect(missingSince.status).toBe(422);
    await expect(missingSince.json()).resolves.toEqual({
      details: 'since-required',
      reason: 'unprocessable-entity',
      status: 'error',
    });

    const badGroup = await syncRequest({
      ...baseRequest,
      groupId: 'other-group',
    });
    expect(badGroup.status).toBe(400);
    await expect(badGroup.text()).resolves.toBe('file-has-reset');

    const badKey = await syncRequest({ ...baseRequest, keyId: 'other-key' });
    expect(badKey.status).toBe(400);
    await expect(badKey.text()).resolves.toBe('file-has-new-key');

    await workerEnv.DB.prepare(
      `UPDATE budget_files SET sync_version = 1 WHERE id = 'file1'`,
    ).run();
    const oldVersion = await syncRequest(baseRequest);
    expect(oldVersion.status).toBe(400);
    await expect(oldVersion.text()).resolves.toBe('file-old-version');
  });

  it('clears Durable Object sync state when resetting or deleting a file', async () => {
    const binding = workerEnv.SYNC_GROUPS;
    if (!binding) throw new Error('SYNC_GROUPS binding required');
    const stub = binding.get(binding.idFromName('group-1'));
    await stub.fetch('https://sync-group/', { method: 'DELETE' });
    const ts1 = new Timestamp(1565374471903, 0, 'client1').toString();
    await syncRequest({
      fileId: 'file1',
      groupId: 'group-1',
      keyId: 'key1',
      since: '0',
      messages: [
        create(MessageEnvelopeSchema, {
          timestamp: ts1,
          isEncrypted: false,
          content: new TextEncoder().encode('persisted'),
        }),
      ],
    });
    const readGroup = async () => {
      const response = await stub.fetch('https://sync-group/', {
        method: 'POST',
        headers: { 'Content-Type': 'application/actual-sync' },
        body: toBinary(
          SyncRequestSchema,
          create(SyncRequestSchema, {
            fileId: 'file1',
            groupId: 'group-1',
            keyId: 'key1',
            since: '0',
            messages: [],
          }),
        ),
      });
      return fromBinary(
        SyncResponseSchema,
        new Uint8Array(await response.arrayBuffer()),
      );
    };
    expect((await readGroup()).messages).toHaveLength(1);
    const reset = await SELF.fetch(`${origin}/sync/reset-user-file`, {
      method: 'POST',
      headers: {
        'X-ACTUAL-TOKEN': ownerToken,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ fileId: 'file1' }),
    });
    expect(reset.status).toBe(200);
    expect((await readGroup()).messages).toHaveLength(0);
  });

  it('serializes concurrent sync requests and deduplicates repeated messages', async () => {
    await workerEnv.DB.prepare(
      "UPDATE budget_files SET current_group_id = 'group-concurrent' WHERE id = 'file1'",
    ).run();
    const binding = workerEnv.SYNC_GROUPS;
    if (!binding) throw new Error('SYNC_GROUPS binding required');
    const stub = binding.get(binding.idFromName('group-concurrent'));
    await stub.fetch('https://sync-group/', { method: 'DELETE' });
    const ts1 = new Timestamp(1565374471910, 0, 'client1').toString();
    const ts2 = new Timestamp(1565374471911, 0, 'client2').toString();
    const makeRequest = (timestamp: string) =>
      syncRequest({
        fileId: 'file1',
        groupId: 'group-concurrent',
        keyId: 'key1',
        since: '0',
        messages: [
          create(MessageEnvelopeSchema, {
            timestamp,
            isEncrypted: false,
            content: new TextEncoder().encode(timestamp),
          }),
        ],
      });
    const responses = await Promise.all([
      makeRequest(ts1),
      makeRequest(ts1),
      makeRequest(ts2),
    ]);
    expect(responses.every(response => response.status === 200)).toBe(true);
    const pull = await syncRequest({
      fileId: 'file1',
      groupId: 'group-concurrent',
      keyId: 'key1',
      since: '0',
      messages: [],
    });
    const body = fromBinary(
      SyncResponseSchema,
      new Uint8Array(await pull.arrayBuffer()),
    );
    expect(body.messages.map(message => message.timestamp)).toEqual([ts1, ts2]);
  });
});

async function syncRequest(
  body: {
    fileId: string;
    groupId: string;
    keyId: string;
    since: string;
    messages:
      | ReturnType<typeof create<typeof MessageEnvelopeSchema>>[]
      | never[];
  },
  token: string | null = ownerToken,
): Promise<Response> {
  const request = create(SyncRequestSchema, body);
  return SELF.fetch(`${origin}/sync`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/actual-sync',
      ...(token ? { 'X-ACTUAL-TOKEN': token } : {}),
    },
    body: toBinary(SyncRequestSchema, request),
  });
}
