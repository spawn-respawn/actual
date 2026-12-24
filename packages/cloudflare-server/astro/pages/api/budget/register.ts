import type { APIRoute } from 'astro';

import { json, ownerRoute } from '#astro/owner-route';
import {
  listAccounts,
  readAccountProperties,
} from '#server/budget/account-queries';
import { readRegister } from '#server/budget/transaction-reads';
import { runD1Query } from '#server/effect-d1';

export const GET: APIRoute = ownerRoute(async (context, DB) => {
  const params = context.url.searchParams;
  const kind = params.get('kind') ?? 'rows';
  const read = <Row extends object>(
    statement: string,
    parameters?: readonly (string | number | null)[],
  ) => runD1Query<Row>(DB, statement, parameters);

  if (kind === 'accounts') {
    return json({ data: await listAccounts(read) });
  }
  if (kind === 'account-properties') {
    const account = params.get('account');
    if (!account || account.length > 256) {
      return json({ error: 'Invalid account id' }, 400);
    }
    return json({ data: await readAccountProperties(read, account) });
  }
  if (kind === 'orphaned-payees') {
    const { results } = await DB.prepare(`
      SELECT p.id FROM budget_payees p
      WHERE p.tombstone = 0 AND p.transfer_acct IS NULL
        AND NOT EXISTS (SELECT 1 FROM budget_transactions t WHERE t.payee_id = p.id AND t.tombstone = 0)
        AND NOT EXISTS (SELECT 1 FROM budget_records r,
          json_tree(json_extract(r.row_json, '$.conditions')) condition
          WHERE r.table_name = 'rules' AND coalesce(json_extract(r.row_json, '$.tombstone'), 0) = 0
            AND condition.atom = p.id)
    `).all();
    return json({ data: results });
  }
  if (kind === 'common-payees') {
    const cutoffDate = new Date();
    cutoffDate.setUTCDate(cutoffDate.getUTCDate() - 84);
    const cutoff = Number(
      cutoffDate.toISOString().slice(0, 10).replaceAll('-', ''),
    );
    const { results } = await DB.prepare(`
      SELECT p.id, p.name, p.favorite, p.learn_categories, p.category,
        NULL AS transfer_acct, TRUE AS common
      FROM budget_payees p
      JOIN budget_transactions t ON t.payee_id = p.id
        AND t.tombstone = 0 AND t.pending = 0 AND t.is_child = 0
        AND t.date > ?
      WHERE p.tombstone = 0 AND length(p.name) > 0
      GROUP BY p.id
      ORDER BY COUNT(t.id) DESC, p.name COLLATE NOCASE
      LIMIT 10
    `)
      .bind(cutoff)
      .all();
    return json({ data: results });
  }
  if (kind === 'payees') {
    const { results } = await DB.prepare(`
      SELECT p.id, coalesce(a.name, p.name) AS name, p.transfer_acct, p.favorite, p.learn_categories, p.category
      FROM budget_payees p LEFT JOIN budget_accounts a ON a.id = p.transfer_acct AND a.tombstone = 0
      WHERE p.tombstone = 0 AND (p.transfer_acct IS NULL OR a.id IS NOT NULL)
      ORDER BY p.transfer_acct IS NOT NULL, name COLLATE NOCASE, p.id
    `).all();
    return json({ data: results });
  }

  const account = params.get('account');
  const id = params.get('id');
  const offbudget = params.get('offbudget');
  const closed = params.get('closed');
  const cleared = params.get('cleared');
  const reconciled = params.get('reconciled');
  const search = params.get('search') ?? '';
  const limit = Number(params.get('limit') ?? 150);
  const offset = Number(params.get('offset') ?? 0);
  if (
    (kind !== 'rows' && kind !== 'sum' && kind !== 'count') ||
    [offbudget, closed, cleared, reconciled].some(
      value => value !== null && value !== '0' && value !== '1',
    ) ||
    search.length > 100 ||
    (account?.length ?? 0) > 256 ||
    (id?.length ?? 0) > 256 ||
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > 1000 ||
    !Number.isSafeInteger(offset) ||
    offset < 0
  ) {
    return json({ error: 'Invalid register query' }, 400);
  }
  const data = await readRegister(DB, {
    kind,
    account,
    id,
    offbudget: offbudget === null ? null : Number(offbudget),
    closed: closed === null ? null : Number(closed),
    cleared: cleared === null ? null : Number(cleared),
    reconciled: reconciled === null ? null : Number(reconciled),
    search,
    limit,
    offset,
    uncategorized: params.get('uncategorized') === '1',
  });
  return json({ data });
});
