import { afterEach, describe, expect, it, vi } from 'vitest';

import { clearAstroBudgetReads } from './astro-budget-cache';
import { readAstroTransactions } from './astro-transaction-read';

describe('hosted transaction query translation', () => {
  afterEach(() => {
    clearAstroBudgetReads();
    vi.unstubAllGlobals();
  });

  it('lowers average, min, and max aggregates and maps their aliases', async () => {
    const requests: Array<Record<string, unknown>> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        requests.push(
          JSON.parse(String(init?.body)) as Record<string, unknown>,
        );
        return new Response(
          JSON.stringify({
            data: [
              {
                month: '2026-10',
                __agg0: -100,
                __agg1: -100,
                __agg2: -100,
                __agg3: -100,
                __agg4: 2,
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }),
    );

    const result = await readAstroTransactions({
      table: 'transactions',
      selectExpressions: [
        { date: { $month: '$date' } },
        { total: { $sum: '$amount' } },
        { average: { $avg: '$amount' } },
        { minimum: { $min: '$amount' } },
        { maximum: { $max: '$amount' } },
        { count: { $count: '*' } },
      ],
      filterExpressions: [],
      groupExpressions: [{ $month: '$date' }],
      orderExpressions: [],
    });

    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      operation: 'totals',
      dimensions: ['month'],
      fields: ['month'],
      aggregates: [
        { op: 'sum', field: 'amount' },
        { op: 'avg', field: 'amount' },
        { op: 'min', field: 'amount' },
        { op: 'max', field: 'amount' },
        { op: 'count', field: '*' },
      ],
    });
    expect(result.data).toEqual([
      {
        date: '2026-10',
        total: -100,
        average: -100,
        minimum: -100,
        maximum: -100,
        count: 2,
      },
    ]);
  });

  it('returns a single calculation result from an aggregate query', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        return new Response(JSON.stringify({ data: [{ __agg0: -250 }] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }),
    );

    const result = await readAstroTransactions({
      table: 'transactions',
      selectExpressions: [{ result: { $avg: '$amount' } }],
      filterExpressions: [],
      groupExpressions: [],
      orderExpressions: [],
      calculation: true,
    });

    expect(result.data).toBe(-250);
  });
});
