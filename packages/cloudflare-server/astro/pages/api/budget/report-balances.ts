import type { APIRoute } from 'astro';

import { bindings } from '#astro/bindings';
import { authorizeOwner, ownerConfigured } from '#astro/owner-session';
import { parseLedgerDate } from '#server/budget/ledger-transfers';

export const GET: APIRoute = async context => {
  const { DB, SINGLE_USER_TOKEN } = bindings;
  if (!DB || !SINGLE_USER_TOKEN || !ownerConfigured(bindings)) {
    return new Response(null, { status: 503 });
  }
  const status = await authorizeOwner(context, SINGLE_USER_TOKEN);
  if (status !== 200) return new Response(null, { status });
  const params = context.url.searchParams;
  const unit = params.get('unit');
  const account = params.get('account');
  const start = parseLedgerDate(params.get('start'));
  const end = parseLedgerDate(params.get('end'));
  let data: unknown;
  if (unit === 'earliest' || unit === 'latest') {
    data =
      await DB.prepare(`SELECT t.id, printf('%04d-%02d-%02d', t.date / 10000, (t.date / 100) % 100, t.date % 100) AS date
      FROM budget_transactions t JOIN budget_accounts a ON a.id = t.account_id AND a.tombstone = 0
      WHERE t.date IS NOT NULL AND t.tombstone = 0 AND t.is_child = 0 AND t.pending = 0
      ORDER BY CASE WHEN ? = 'earliest' THEN t.date ELSE -t.date END, t.id LIMIT 1`)
        .bind(unit)
        .first();
  } else if (
    account &&
    account.length <= 256 &&
    start !== null &&
    unit === 'opening'
  ) {
    const balance =
      await DB.prepare(`SELECT COALESCE(SUM(t.amount), 0) AS amount
      FROM budget_transactions t JOIN budget_accounts a ON a.id = t.account_id AND a.tombstone = 0
      WHERE t.tombstone = 0 AND t.is_child = 0 AND t.pending = 0 AND t.account_id = ? AND t.date < ?`)
        .bind(account, start)
        .first<{ amount: number }>();
    data = balance?.amount ?? 0;
  } else if (
    account &&
    account.length <= 256 &&
    start !== null &&
    end !== null &&
    ['day', 'month', 'year'].includes(unit ?? '')
  ) {
    const length = unit === 'year' ? 4 : unit === 'month' ? 7 : 10;
    const rows =
      await DB.prepare(`SELECT substr(printf('%04d-%02d-%02d', t.date / 10000, (t.date / 100) % 100, t.date % 100), 1, ?) AS date, SUM(t.amount) AS amount
      FROM budget_transactions t JOIN budget_accounts a ON a.id = t.account_id AND a.tombstone = 0
      WHERE t.tombstone = 0 AND t.is_child = 0 AND t.pending = 0 AND t.account_id = ? AND t.date BETWEEN ? AND ? GROUP BY 1 ORDER BY 1`)
        .bind(length, account, start, end)
        .all();
    data = rows.results;
  } else {
    return new Response(null, { status: 400 });
  }
  return Response.json(
    { data },
    { headers: { 'Cache-Control': 'private, no-store' } },
  );
};
