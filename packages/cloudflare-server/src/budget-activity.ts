export function budgetActivityTotals(db: D1Database, lastDay: number) {
  return db
    .prepare(`SELECT date / 100 AS month, category, SUM(amount) AS amount
    FROM budget_activity WHERE date BETWEEN ?1 AND ?2 GROUP BY 1, 2`)
    .bind(19000101, lastDay);
}

export function monthEnd(month: number) {
  return (
    month * 100 +
    new Date(Date.UTC(Math.floor(month / 100), month % 100, 0)).getUTCDate()
  );
}

export function parseActivityPage(value: string | null) {
  const page = value === null ? 1 : Number(value);
  return Number.isSafeInteger(page) && page > 0 && page <= 100000 ? page : null;
}

export function validActivityCategory(value: string | null): value is string {
  return value !== null && value.trim().length > 0 && value.length <= 256;
}

type Transaction = {
  id: string;
  date: number;
  amount: number;
  notes: string | null;
  isSplit: number;
  account: string;
  accountId: string;
  payee: string | null;
};

export async function readBudgetActivity(
  db: D1Database,
  month: number,
  category: string,
  page: number,
) {
  const start = month * 100 + 1;
  const end = monthEnd(month);
  const pageSize = 50;
  const [summary, rows] = await db.batch([
    db
      .prepare(`SELECT c.id, c.name, COUNT(activity.id) AS count, COALESCE(SUM(activity.amount), 0) AS amount
      FROM budget_categories c JOIN budget_category_groups g ON g.id = c.category_group_id AND g.tombstone = 0
      LEFT JOIN budget_activity activity ON activity.category = c.id AND activity.date BETWEEN ?1 AND ?2
      WHERE c.id = ?3 AND c.tombstone = 0 GROUP BY c.id`)
      .bind(start, end, category),
    db
      .prepare(`SELECT t.id, t.date, t.amount, t.notes, t.isSplit, t.account, t.account_id AS accountId,
        COALESCE(p.name, transfer.name, t.description, t.imported_description) AS payee
      FROM budget_activity t
      LEFT JOIN budget_payees p ON p.id = t.payee_id
      LEFT JOIN budget_accounts transfer ON transfer.id = p.transfer_acct
      WHERE t.category = ?3 AND t.date BETWEEN ?1 AND ?2
      ORDER BY t.date DESC, t.id DESC LIMIT ?4 OFFSET ?5`)
      .bind(start, end, category, pageSize, (page - 1) * pageSize),
  ]);
  const [details] = summary.results as {
    id: string;
    name: string;
    count: number;
    amount: number;
  }[];
  if (!details) return null;
  return {
    ...details,
    page,
    hasNext: page * pageSize < details.count,
    transactions: rows.results as Transaction[],
  };
}
