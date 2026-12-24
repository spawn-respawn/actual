import type { SqliteClient } from '@effect/sql-sqlite-wasm';
import { Effect, Schema } from 'effect';

import { withBudgetDatabase } from './astro-opfs-budget';

const path = '/api/budget/sync-note';
const requestTimeout = 3000;

const stateSchema = Schema.Struct({
  revision: Schema.NonNegativeInt,
  note: Schema.NullOr(Schema.String),
});
const appliedSchema = Schema.Struct({
  status: Schema.Literal('applied'),
  revision: Schema.NonNegativeInt,
});

type LocalNote = {
  id: string;
  note: string | null;
  revision: number;
  operationId: string | null;
  operationNote: string | null;
  blocked: number;
};

function withNotes<A, E>(
  use: (sql: SqliteClient.SqliteClient) => Effect.Effect<A, E>,
) {
  return withBudgetDatabase(sql =>
    Effect.gen(function* () {
      // Keep the visible edit and its outbox operation in the same row:
      // a committed draft is never missing the metadata needed to replay.
      yield* sql`
        CREATE TABLE IF NOT EXISTS notes (
          id TEXT PRIMARY KEY NOT NULL,
          note TEXT,
          revision INTEGER NOT NULL,
          operationId TEXT,
          operationNote TEXT,
          blocked INTEGER NOT NULL DEFAULT 0
        )
      `;
      return yield* use(sql);
    }),
  );
}

const selectNote = (sql: SqliteClient.SqliteClient, id: string) =>
  sql<LocalNote>`SELECT * FROM notes WHERE id = ${id}`;

function fetchNote(id: string) {
  return Effect.tryPromise({
    try: async signal => {
      const response = await fetch(`${path}?${new URLSearchParams({ id })}`, {
        signal: AbortSignal.any([signal, AbortSignal.timeout(requestTimeout)]),
      });
      if (response.status === 401 || response.status === 403) {
        return { status: 'unauthorized' } as const;
      }
      if (!response.ok) return { status: 'unavailable' } as const;
      const state = Schema.decodeUnknownSync(stateSchema)(
        await response.json(),
      );
      return { status: 'ok', state } as const;
    },
    catch: () => undefined,
  }).pipe(Effect.orElseSucceed(() => ({ status: 'unavailable' }) as const));
}

const refreshNote = (sql: SqliteClient.SqliteClient, id: string) =>
  Effect.gen(function* () {
    const [local] = yield* selectNote(sql, id);
    const remote = yield* fetchNote(id);
    if (remote.status === 'unauthorized') {
      return yield* Effect.fail(new Error('Budget session expired'));
    }
    if (local?.operationId || remote.status !== 'ok') return local;
    const { revision, note } = remote.state;
    yield* sql`
      INSERT INTO notes (id, note, revision) VALUES (${id}, ${note}, ${revision})
      ON CONFLICT (id) DO UPDATE SET note = excluded.note, revision = excluded.revision
    `;
    return { id, note, revision };
  });

export function readLocalNote(id: string) {
  return withNotes(sql =>
    Effect.gen(function* () {
      const row = yield* refreshNote(sql, id);
      if (!row) {
        return yield* Effect.fail(new Error('Note has not been downloaded'));
      }
      return row.note === null ? null : { id, note: row.note };
    }),
  );
}

export function saveLocalNote(id: string, note: string) {
  if (!id.trim() || id.length > 256 || note.length > 40_000) {
    return Promise.reject(new Error('Invalid budget note'));
  }
  return withNotes(sql =>
    Effect.gen(function* () {
      const [cached] = yield* selectNote(sql, id);
      if (!cached && !(yield* refreshNote(sql, id))) {
        return yield* Effect.fail(
          new Error('Open the note online before editing offline'),
        );
      }
      yield* sql`
        UPDATE notes SET note = ${note},
          operationNote = CASE WHEN operationId IS NULL THEN ${note} ELSE operationNote END,
          operationId = coalesce(operationId, ${crypto.randomUUID()})
        WHERE id = ${id}
      `;
      return { note: { id, note } };
    }),
  );
}

const sendOperation = (
  operationId: string,
  baseRevision: number,
  id: string,
  note: string,
) =>
  Effect.tryPromise({
    try: async signal => {
      const response = await fetch(path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ operationId, baseRevision, id, note }),
        signal: AbortSignal.any([signal, AbortSignal.timeout(requestTimeout)]),
      });
      if (response.status === 409) return { status: 'blocked' } as const;
      if (!response.ok) return { status: 'retry' } as const;
      return Schema.decodeUnknownSync(appliedSchema)(await response.json());
    },
    catch: () => undefined,
  }).pipe(Effect.orElseSucceed(() => ({ status: 'retry' }) as const));

export function syncLocalNotes() {
  return withNotes(sql =>
    Effect.gen(function* () {
      for (;;) {
        const [row] = yield* sql<LocalNote>`
          SELECT * FROM notes WHERE operationId IS NOT NULL AND blocked = 0 ORDER BY rowid LIMIT 1
        `;
        if (!row?.operationId || row.operationNote === null) return;
        const result = yield* sendOperation(
          row.operationId,
          row.revision,
          row.id,
          row.operationNote,
        );
        if (result.status === 'retry') return;
        if (result.status === 'blocked') {
          // Do not rebase automatically. Keep the latest local draft, the
          // rejected payload and its revision available for conflict recovery.
          yield* sql`UPDATE notes SET blocked = 1 WHERE id = ${row.id}`;
        } else {
          // A newer offline edit may have arrived after this operation was
          // staged. Assign it a fresh ID only once its predecessor is accepted.
          const hasNewerDraft = row.note !== row.operationNote;
          yield* sql`
            UPDATE notes SET revision = ${result.revision},
              operationId = ${hasNewerDraft ? crypto.randomUUID() : null},
              operationNote = ${hasNewerDraft ? row.note : null}
            WHERE id = ${row.id}
          `;
        }
      }
    }),
  );
}
