import {
  create,
  fromBinary,
  merkle,
  MessageEnvelopeSchema,
  SyncRequestSchema,
  SyncResponseSchema,
  Timestamp,
  toBinary,
} from '@actual-app/crdt';
// The Worker runtime provides this virtual module.
// oxlint-disable-next-line actual/no-extraneous-dependencies
import { DurableObject } from 'cloudflare:workers';

type SyncRow = {
  timestamp: string;
  is_encrypted: number;
  content: ArrayBuffer;
};

export class SyncGroup extends DurableObject<Record<string, unknown>> {
  constructor(ctx: DurableObjectState, env: Record<string, unknown>) {
    super(ctx, env);
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS messages_binary (
        timestamp TEXT PRIMARY KEY,
        is_encrypted INTEGER NOT NULL,
        content BLOB NOT NULL
      );
      CREATE TABLE IF NOT EXISTS messages_merkles (
        id INTEGER PRIMARY KEY,
        merkle TEXT NOT NULL
      );
    `);
  }

  async fetch(request: Request): Promise<Response> {
    if (request.method === 'DELETE') {
      this.ctx.storage.transactionSync(() => {
        this.ctx.storage.sql.exec(
          'DELETE FROM messages_binary; DELETE FROM messages_merkles;',
        );
      });
      return new Response(null, { status: 204 });
    }
    if (request.method !== 'POST') {
      return new Response(null, {
        status: 405,
        headers: { Allow: 'POST, DELETE' },
      });
    }
    let requestPb;
    try {
      requestPb = fromBinary(
        SyncRequestSchema,
        new Uint8Array(await request.arrayBuffer()),
      );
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

    const newMessages = this.ctx.storage.sql
      .exec<SyncRow>(
        `SELECT timestamp, is_encrypted, content
         FROM messages_binary WHERE timestamp > ? ORDER BY timestamp`,
        requestPb.since,
      )
      .toArray();

    const trie = this.ctx.storage.transactionSync(() => {
      let current = loadMerkle(this.ctx);
      for (const message of requestPb.messages) {
        const existing = this.ctx.storage.sql
          .exec<{ timestamp: string }>(
            'SELECT timestamp FROM messages_binary WHERE timestamp = ?',
            message.timestamp,
          )
          .toArray();
        if (existing.length > 0) continue;
        const content = message.content ?? new Uint8Array(0);
        const buffer = content.buffer.slice(
          content.byteOffset,
          content.byteOffset + content.byteLength,
        );
        this.ctx.storage.sql.exec(
          `INSERT OR IGNORE INTO messages_binary
             (timestamp, is_encrypted, content) VALUES (?, ?, ?)`,
          message.timestamp,
          message.isEncrypted ? 1 : 0,
          buffer,
        );
        const timestamp = Timestamp.parse(message.timestamp);
        if (timestamp !== null) {
          current = merkle.insert(current, timestamp);
        }
      }
      current = merkle.prune(current);
      this.ctx.storage.sql.exec(
        `INSERT INTO messages_merkles (id, merkle) VALUES (1, ?)
         ON CONFLICT(id) DO UPDATE SET merkle = excluded.merkle`,
        JSON.stringify(current),
      );
      return current;
    });

    const responsePb = create(SyncResponseSchema, {
      merkle: JSON.stringify(trie),
      messages: newMessages.map(row =>
        create(MessageEnvelopeSchema, {
          timestamp: row.timestamp,
          isEncrypted: row.is_encrypted === 1,
          content: new Uint8Array(row.content),
        }),
      ),
    });
    return new Response(toBinary(SyncResponseSchema, responsePb), {
      status: 200,
      headers: {
        'Content-Type': 'application/actual-sync',
        'X-ACTUAL-SYNC-METHOD': 'simple',
      },
    });
  }
}

function loadMerkle(ctx: DurableObjectState): Record<string, unknown> {
  const rows = ctx.storage.sql
    .exec<{ merkle: string }>('SELECT merkle FROM messages_merkles LIMIT 1')
    .toArray();
  if (rows.length === 0) return {};
  try {
    const parsed: unknown = JSON.parse(rows[0].merkle);
    return parsed !== null &&
      typeof parsed === 'object' &&
      !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}
