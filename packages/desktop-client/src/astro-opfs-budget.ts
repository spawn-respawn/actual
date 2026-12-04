import { SqliteClient } from '@effect/sql-sqlite-wasm';
import { Effect } from 'effect';

// The adapter's access-handle pool is exclusive at the origin level.
const lock = 'actual-effect-opfs';

export function withBudgetDatabase<A, E>(
  use: (sql: SqliteClient.SqliteClient) => Effect.Effect<A, E>,
) {
  return navigator.locks.request(lock, async () => {
    const worker = new Worker(
      new URL('./astro-notes-opfs.worker.ts', import.meta.url),
      { type: 'module' },
    );
    const { port1, port2 } = new MessageChannel();
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 20_000);
    const closed = new Promise<void>(resolve => {
      worker.onmessage = ({ data }: MessageEvent<string>) => {
        if (data === 'failed') controller.abort();
        resolve();
      };
      worker.onerror = () => {
        controller.abort();
        resolve();
      };
    });

    try {
      port1.start();
      worker.postMessage(null, [port2]);
      return await Effect.runPromise(
        Effect.gen(function* () {
          const sql = yield* SqliteClient.SqliteClient;
          return yield* use(sql);
        }).pipe(
          Effect.provide(SqliteClient.layer({ worker: Effect.succeed(port1) })),
        ),
        { signal: controller.signal },
      );
    } finally {
      window.clearTimeout(timeout);
      // The Effect layer sends 'close'. Wait for SQLite to close before
      // terminating the access-handle pool and giving another tab the lock.
      let closeTimeout: number | undefined;
      await Promise.race([
        closed,
        new Promise<void>(resolve => {
          closeTimeout = window.setTimeout(resolve, 500);
        }),
      ]);
      window.clearTimeout(closeTimeout);
      port1.close();
      worker.terminate();
    }
  });
}
