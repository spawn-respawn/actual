import * as D1Client from '@effect/sql-d1/D1Client';
import { Effect } from 'effect';

// Use for row queries. Keep native D1 batches where atomicity, statement
// ordering, or the per-statement change count is part of the write contract.
export function runD1Query<A extends object>(
  db: D1Database,
  statement: string,
  parameters: readonly unknown[] = [],
): Promise<readonly A[]> {
  return withD1Client(db, sql => sql.unsafe<A>(statement, parameters));
}

export function withD1Client<A, E>(
  db: D1Database,
  use: (sql: D1Client.D1Client) => Effect.Effect<A, E>,
): Promise<A> {
  return Effect.runPromise(
    Effect.flatMap(D1Client.D1Client, use).pipe(
      Effect.provide(D1Client.layer({ db })),
    ),
  );
}
