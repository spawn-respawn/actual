type SqlParameter = string | number | null;

type ReadSql = <Row extends object>(
  statement: string,
  parameters?: readonly SqlParameter[],
) => Promise<readonly Row[]>;

export type AccountListRow = {
  id: string;
  name: string;
  offbudget: number;
  closed: number;
  sort_order: number | null;
  last_reconciled: string | null;
};

export type AccountProperties = {
  balance: number;
  numTransactions: number;
};

// The D1 binding and local replica run the same fixed SQL. Callers choose
// a named operation and supply values, never tables, expressions or SQL.
export function listAccounts(read: ReadSql) {
  return read<AccountListRow>(`
    SELECT id, name, offbudget, closed, sort_order, last_reconciled
    FROM budget_accounts
    WHERE tombstone = 0
    ORDER BY closed, offbudget, sort_order, id
  `);
}

export async function readAccountProperties(read: ReadSql, accountId: string) {
  const [row] = await read<AccountProperties>(
    `
    SELECT COALESCE(SUM(t.amount), 0) AS balance, COUNT(*) AS numTransactions
    FROM budget_transactions t
    JOIN budget_accounts a ON a.id = t.account_id AND a.tombstone = 0
    WHERE t.account_id = ?
      AND t.tombstone = 0 AND t.pending = 0 AND t.is_child = 0 AND t.date IS NOT NULL
    `,
    [accountId],
  );
  return row ?? { balance: 0, numTransactions: 0 };
}
