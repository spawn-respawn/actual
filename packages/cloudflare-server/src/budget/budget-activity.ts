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
