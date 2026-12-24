import type { APIRoute } from 'astro';

import { bindings } from '#astro/bindings';
import { authorizeOwner, ownerConfigured } from '#astro/owner-session';
import { parseLedgerDate } from '#server/budget/ledger-transfers';
import { runD1Query } from '#server/effect-d1';

export const GET: APIRoute = async context => {
  const { DB, SINGLE_USER_TOKEN } = bindings;
  if (!DB || !SINGLE_USER_TOKEN || !ownerConfigured(bindings)) {
    return new Response(null, { status: 503 });
  }
  const status = await authorizeOwner(context, SINGLE_USER_TOKEN);
  if (status !== 200) return new Response(null, { status });
  const params = context.url.searchParams;
  const start = parseLedgerDate(params.get('start'));
  const end = parseLedgerDate(params.get('end'));
  const unit = params.get('unit');
  if (start === null || end === null || (unit !== 'day' && unit !== 'month')) {
    return new Response(null, { status: 400 });
  }

  const results = await runD1Query<{
    date: string | null;
    isTransfer: string | null;
    positive: number;
    amount: number;
  }>(
    DB,
    `
    WITH entries AS (
      SELECT CASE WHEN t.date < ?1 THEN NULL ELSE
        substr(printf('%04d-%02d-%02d', t.date / 10000, (t.date / 100) % 100, t.date % 100), 1, ?3)
        END AS date,
        CASE WHEN t.date >= ?1 AND (t.transferred_id IS NOT NULL OR p.transfer_acct IS NOT NULL)
          THEN 'transfer' ELSE NULL END AS isTransfer,
        CASE WHEN t.date < ?1 THEN 0 ELSE t.amount > 0 END AS positive,
        t.amount
      FROM budget_transactions t
      JOIN budget_accounts a ON a.id = t.account_id AND a.tombstone = 0 AND a.offbudget = 0
      LEFT JOIN budget_payees p ON p.id = t.payee_id
      WHERE t.date <= ?2 AND t.tombstone = 0 AND t.pending = 0 AND t.is_child = 0
    )
    SELECT date, isTransfer, positive, SUM(amount) AS amount
    FROM entries GROUP BY date, isTransfer, positive ORDER BY date
  `,
    [start, Math.max(end, start - 1), unit === 'month' ? 7 : 10],
  );
  const opening = results.find(row => row.date === null)?.amount ?? 0;
  const income = results.filter(row => row.date !== null && row.positive);
  const expenses = results.filter(row => row.date !== null && !row.positive);
  return Response.json(
    { data: [opening, income, expenses] },
    {
      headers: { 'Cache-Control': 'private, no-store' },
    },
  );
};
