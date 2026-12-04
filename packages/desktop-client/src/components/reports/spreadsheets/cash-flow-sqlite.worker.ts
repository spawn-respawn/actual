import { SqliteClient } from '@effect/sql-sqlite-wasm';
import { Effect } from 'effect';

import type { CashFlowData } from './cash-flow-sqlite';

type GroupedBucket = {
  month: string;
  transfer: string | null;
  positive: number;
  total: number;
};

const sqlite = SqliteClient.layerMemory({});

self.onmessage = ({ data }: MessageEvent<CashFlowData>) => {
  void Effect.runPromise(groupMonthly(data).pipe(Effect.provide(sqlite))).then(
    result => self.postMessage(result),
    () => self.postMessage(null),
  );
};

function groupMonthly([opening, income, expenses]: CashFlowData) {
  return Effect.gen(function* () {
    const sql = yield* SqliteClient.SqliteClient;
    const grouped = yield* sql<GroupedBucket>`
      WITH buckets AS (
        SELECT value AS bucket, 1 AS positive FROM json_each(${JSON.stringify(income)})
        UNION ALL
        SELECT value AS bucket, 0 AS positive FROM json_each(${JSON.stringify(expenses)})
      )
      SELECT substr(bucket ->> 'date', 1, 7) AS month,
        bucket ->> 'isTransfer' AS transfer, positive,
        sum(bucket ->> 'amount') AS total
      FROM buckets
      GROUP BY month, transfer, positive
      ORDER BY month, transfer, positive
    `;
    const monthly: CashFlowData = [opening, [], []];
    for (const { month, transfer, total, positive } of grouped) {
      if (
        typeof month !== 'string' ||
        (transfer !== null && typeof transfer !== 'string') ||
        !Number.isSafeInteger(total)
      ) {
        throw new Error('Invalid SQLite report result');
      }
      monthly[positive === 1 ? 1 : 2].push({
        date: month,
        isTransfer: transfer,
        amount: total,
      });
    }
    return monthly;
  });
}
