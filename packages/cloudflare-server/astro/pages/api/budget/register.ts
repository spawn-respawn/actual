import type { APIRoute } from 'astro';

import { bindings } from '#astro/bindings';
import { authorizeOwner, ownerConfigured } from '#astro/owner-session';
import {
  listAccounts,
  readAccountProperties,
} from '#server/budget/account-queries';
import { runD1Query } from '#server/effect-d1';

function json(body: Record<string, unknown>, status = 200) {
  return Response.json(body, {
    status,
    headers: { 'Cache-Control': 'private, no-store' },
  });
}

export const GET: APIRoute = async context => {
  const { DB, SINGLE_USER_TOKEN } = bindings;
  if (!DB || !SINGLE_USER_TOKEN || !ownerConfigured(bindings)) {
    return json({ error: 'Server not configured' }, 503);
  }
  const status = await authorizeOwner(context, SINGLE_USER_TOKEN);
  if (status !== 200) return json({ error: 'Unauthorized' }, status);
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
    !['rows', 'sum', 'count'].includes(kind) ||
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
  const filters = [account, offbudget, closed, cleared, reconciled].map(
    (value, index) => (index && value !== null ? Number(value) : value),
  );
  const { results } = await DB.prepare(`
    WITH matched AS (
    SELECT t.id, t.date, t.sort_order, t.amount
    FROM budget_transactions t JOIN budget_accounts a ON a.id = t.account_id AND a.tombstone = 0
    LEFT JOIN budget_records pm ON pm.table_name = 'payee_mapping' AND pm.record_key = t.payee_id
    LEFT JOIN budget_payees p ON p.id = coalesce(json_extract(pm.row_json, '$.targetId'), t.payee_id) AND p.tombstone = 0
    LEFT JOIN budget_transactions other ON other.id = t.transferred_id AND other.tombstone = 0
    LEFT JOIN budget_accounts pa ON pa.id = coalesce(other.account_id, p.transfer_acct)
    LEFT JOIN budget_categories c ON c.id = t.category_id
    WHERE t.tombstone = 0 AND t.pending = 0 AND t.is_child = 0 AND t.date IS NOT NULL
      AND (?1 IS NULL OR t.account_id = ?1)
      AND (?11 IS NULL OR t.id = ?11)
      AND (?2 IS NULL OR a.offbudget = ?2)
      AND (?3 IS NULL OR a.closed = ?3)
      AND (?4 IS NULL OR t.cleared = ?4)
      AND (?5 IS NULL OR t.reconciled = ?5)
      AND (?10 = 0 OR (a.offbudget = 0 AND t.category_id IS NULL AND t.is_parent = 0 AND
        (coalesce(other.account_id, p.transfer_acct) IS NULL OR pa.offbudget = 1)))
      AND (?6 = '' OR instr(lower(coalesce(p.name, pa.name, t.description, t.imported_description, '')), lower(?6)) > 0
        OR instr(lower(coalesce(t.notes, '')), lower(?6)) > 0
        OR instr(lower(coalesce(c.name, '')), lower(?6)) > 0
        OR instr(lower(a.name), lower(?6)) > 0)
    ), roots AS (
      SELECT id, date, sort_order FROM matched WHERE ?9 = 'rows'
      ORDER BY date DESC, sort_order DESC, id DESC LIMIT ?7 OFFSET ?8
    ), register AS (
    SELECT NULL AS total, roots.date AS root_date, roots.sort_order AS root_order, roots.id AS root_id, t.id, t.date, t.account_id AS account, t.payee_id AS payee, t.category_id AS category,
      t.amount, t.notes, t.imported_description AS imported_payee, t.sort_order, t.is_parent, t.is_child,
      t.parent_id, t.cleared, t.reconciled, t.starting_balance_flag, t.transferred_id AS transfer_id
    FROM roots JOIN budget_transactions t ON t.id = roots.id
      OR (t.parent_id = roots.id AND t.is_child = 1 AND t.tombstone = 0)
    )
    SELECT * FROM register
    UNION ALL
    SELECT CASE WHEN ?9 = 'sum' THEN COALESCE(SUM(amount), 0) ELSE COUNT(*) END,
      NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL
    FROM matched HAVING ?9 != 'rows'
    ORDER BY root_date DESC, root_order DESC, root_id DESC, is_child, sort_order, id
  `)
    .bind(
      ...filters,
      search,
      limit,
      offset,
      kind,
      Number(params.get('uncategorized') === '1'),
      id,
    )
    .all();
  if (kind !== 'rows') return json({ data: results[0]?.total ?? 0 });
  return json({
    data: results.map(
      ({
        total: _total,
        root_date: _date,
        root_order: _order,
        root_id: _id,
        ...row
      }) => row,
    ),
  });
};
