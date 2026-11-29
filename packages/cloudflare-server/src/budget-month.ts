type Group = { id: string; name: string; income: number; hidden: number };
type Category = {
  id: string;
  name: string;
  groupId: string;
  income: number;
  hidden: number;
};
type Activity = { month: number; category: string; amount: number };
type Allocation = Activity & { carryover: number };
type Hold = { month: number; amount: number };
type Values = { budgeted: number; activity: number; balance: number };
type Mode = 'envelope' | 'tracking';

function monthIndex(month: number) {
  return Math.floor(month / 100) * 12 + (month % 100) - 1;
}

function validMonth(month: number) {
  return (
    Number.isInteger(month) &&
    month >= 190001 &&
    month <= 999912 &&
    month % 100 >= 1 &&
    month % 100 <= 12
  );
}

function sumValues(rows: Values[]): Values {
  return rows.reduce(
    (sum, row) => ({
      budgeted: sum.budgeted + row.budgeted,
      activity: sum.activity + row.activity,
      balance: sum.balance + row.balance,
    }),
    { budgeted: 0, activity: 0, balance: 0 },
  );
}

// Mirrors the category and summary cells in loot-core's envelope.ts and
// tracking.ts. Dates are YYYYMM in storage; financial values are signed cents.
function projectMonth({
  mode,
  month,
  groups,
  categories,
  allocations,
  activity,
  holds,
}: {
  mode: Mode;
  month: number;
  groups: Group[];
  categories: Category[];
  allocations: Allocation[];
  activity: Activity[];
  holds: Hold[];
}) {
  const target = monthIndex(month);
  const months = new Set([target]);
  function indexRows<T extends { month: number }>(
    rows: T[],
    key: (row: T, index: number) => string,
  ) {
    const result = new Map<string, T>();
    for (const row of rows) {
      if (!validMonth(row.month) || row.month > month) continue;
      const index = monthIndex(row.month);
      months.add(index);
      // Two empty months settle overspending even when the first month
      // inherited a negative balance with carryover. Later gaps are inert.
      if (index < target) months.add(index + 1);
      if (index + 1 < target) months.add(index + 2);
      result.set(key(row, index), row);
    }
    return result;
  }
  const categoryKey = (row: Activity, index: number) =>
    `${index}:${row.category}`;
  const allocationMap = indexRows(allocations, categoryKey);
  const activityMap = indexRows(activity, categoryKey);
  const holdMap = indexRows(holds, (_, index) => String(index));
  const envelope = mode === 'envelope';
  const incomeGroup = groups.find(group => group.income);
  const expenseGroups = new Set(
    groups.filter(group => !group.income).map(group => group.id),
  );
  const balances = new Map<string, { balance: number; carryover: boolean }>();
  let fromLastMonth = 0;
  let available = 0;
  let lastMonthOverspent = 0;
  let buffered = 0;
  let held = 0;
  let toBudget = 0;

  function calculateRows(index: number) {
    let income = 0;
    let autoHold = 0;
    let totalBudgeted = 0;
    lastMonthOverspent = 0;
    const rows = categories.map(category => {
      const key = `${index}:${category.id}`;
      const allocation = allocationMap.get(key);
      const amount = activityMap.get(key)?.amount ?? 0;
      const budgeted =
        envelope && category.income ? 0 : (allocation?.amount ?? 0);
      const previous = balances.get(category.id);
      const previousAmount = previous?.balance ?? 0;
      const carryover = allocation?.carryover === 1;
      const carried = previous?.carryover
        ? previousAmount
        : envelope
          ? Math.max(0, previousAmount)
          : 0;
      const balance =
        envelope && category.income
          ? 0
          : budgeted + (category.income ? -amount : amount) + carried;
      balances.set(category.id, { balance, carryover });

      if (category.groupId === incomeGroup?.id) income += amount;
      if (category.income && carryover) autoHold += amount;
      if (!category.income && !previous?.carryover) {
        lastMonthOverspent += Math.min(0, previousAmount);
      }
      if (expenseGroups.has(category.groupId)) totalBudgeted += budgeted;
      return { ...category, budgeted, activity: amount, balance, carryover };
    });

    if (envelope) {
      fromLastMonth = toBudget + held;
      available = fromLastMonth + income;
      buffered = holdMap.get(String(index))?.amount ?? 0;
      held = buffered || autoHold;
      toBudget = available + lastMonthOverspent - totalBudgeted - held;
    }
    return rows;
  }

  for (const index of [...months].sort((a, b) => a - b)) {
    if (index !== target) calculateRows(index);
  }
  const rows = calculateRows(target);
  const grouped = groups.map(group => {
    const children = rows.filter(row => row.groupId === group.id);
    return {
      ...group,
      categories: children,
      totals: sumValues(
        envelope ? children : children.filter(row => !row.hidden),
      ),
    };
  });
  const income = grouped.find(group => group.income)?.totals;
  const totals = sumValues(
    grouped
      .filter(group => !group.income && (envelope || !group.hidden))
      .map(group => group.totals),
  );
  return {
    month: formatBudgetMonth(month),
    mode,
    groups: grouped,
    totals,
    summary: envelope
      ? {
          income: income?.activity ?? 0,
          fromLastMonth,
          available,
          lastMonthOverspent,
          buffered,
          held,
          toBudget,
        }
      : {
          income: income?.activity ?? 0,
          budgetedIncome: income?.budgeted ?? 0,
          budgetedSavings: (income?.budgeted ?? 0) - totals.budgeted,
          actualSavings: (income?.activity ?? 0) + totals.activity,
        },
  };
}

export function parseBudgetMonth(value: string | null) {
  if (!value || !/^\d{4}-\d{2}$/.test(value)) return null;
  const month = Number(value.replace('-', ''));
  return validMonth(month) ? month : null;
}

function formatBudgetMonth(month: number) {
  return `${Math.floor(month / 100)}-${String(month % 100).padStart(2, '0')}`;
}

export async function readBudgetMonth(db: D1Database, month: number) {
  const [result] = await readBudgetMonths(db, [month]);
  return result;
}

export async function readBudgetMonths(db: D1Database, months: number[]) {
  if (months.length < 1 || months.length > 3 || !months.every(validMonth)) {
    throw new RangeError('Expected one to three valid budget months');
  }
  const month = Math.max(...months);
  const lastDay = new Date(
    Date.UTC(Math.floor(month / 100), month % 100, 0),
  ).getUTCDate();
  const [
    preferences,
    groups,
    categories,
    allocations,
    activity,
    holds,
    revision,
    notes,
  ] = await db.batch([
    db.prepare(`SELECT json_extract(row_json, '$.value') AS mode FROM budget_records
      WHERE table_name = 'preferences' AND record_key = 'budgetType'`),
    db.prepare(`SELECT id, name, is_income AS income, hidden FROM budget_category_groups
      WHERE tombstone = 0 ORDER BY is_income, sort_order, id`),
    db.prepare(`SELECT c.id, c.name, c.category_group_id AS groupId, c.is_income AS income, c.hidden
      FROM budget_categories c JOIN budget_category_groups g ON g.id = c.category_group_id
      WHERE c.tombstone = 0 AND g.tombstone = 0 ORDER BY c.sort_order, c.id`),
    db
      .prepare(`SELECT CAST(json_extract(row_json, '$.month') AS INTEGER) AS month,
        json_extract(row_json, '$.category') AS category,
        COALESCE(json_extract(row_json, '$.amount'), 0) AS amount,
        json_extract(row_json, '$.carryover') AS carryover
      FROM budget_records WHERE table_name = CASE WHEN (
        SELECT json_extract(row_json, '$.value') FROM budget_records
        WHERE table_name = 'preferences' AND record_key = 'budgetType'
      ) = 'tracking'
        THEN 'reflect_budgets' ELSE 'zero_budgets' END
        AND CAST(json_extract(row_json, '$.month') AS INTEGER) <= ?`)
      .bind(month),
    // Like Actual's v_transactions_internal_alive: count split children with
    // live parents, not the parents themselves, and exclude off-budget legs.
    // Native categories may not yet have an imported mapping row.
    db
      .prepare(`SELECT t.date / 100 AS month,
        CASE WHEN m.record_key IS NULL THEN t.category_id ELSE json_extract(m.row_json, '$.transferId') END AS category,
        SUM(t.amount) AS amount
      FROM budget_transactions t
      JOIN budget_accounts a ON a.id = t.account_id AND a.offbudget = 0
      LEFT JOIN budget_transactions p ON t.is_child = 1 AND p.id = t.parent_id
      LEFT JOIN budget_records m ON m.table_name = 'category_mapping' AND m.record_key = t.category_id
      WHERE t.tombstone = 0 AND t.is_parent = 0 AND t.category_id IS NOT NULL
        AND (t.is_child = 0 OR p.tombstone = 0)
        AND t.date BETWEEN 19000101 AND ?
      GROUP BY 1, 2`)
      .bind(month * 100 + lastDay),
    db.prepare(`SELECT CAST(REPLACE(json_extract(row_json, '$.id'), '-', '') AS INTEGER) AS month,
        COALESCE(json_extract(row_json, '$.buffered'), 0) AS amount
      FROM budget_records WHERE table_name = 'zero_budget_months'`),
    db.prepare(
      "SELECT revision FROM budget_revisions WHERE id = 'hosted-budget'",
    ),
    db
      .prepare(`SELECT record_key AS id, json_extract(row_json, '$.note') AS note
      FROM budget_records WHERE table_name = 'notes'
        AND record_key IN (SELECT value FROM json_each(?))`)
      .bind(
        JSON.stringify(
          months.map(target => `budget-${formatBudgetMonth(target)}`),
        ),
      ),
  ]);
  const [setting] = preferences.results as Array<{ mode: string | null }>;
  const [version] = revision.results as Array<{ revision: number }>;
  const monthNotes = new Map(
    (notes.results as Array<{ id: string; note: string | null }>).map(
      ({ id, note }) => [id, note],
    ),
  );
  return months.map(target => ({
    revision: version?.revision ?? 0,
    note: monthNotes.get(`budget-${formatBudgetMonth(target)}`) ?? '',
    ...projectMonth({
      mode: setting?.mode === 'tracking' ? 'tracking' : 'envelope',
      month: target,
      groups: groups.results as Group[],
      categories: categories.results as Category[],
      allocations: allocations.results as Allocation[],
      activity: activity.results as Activity[],
      holds: holds.results as Hold[],
    }),
  }));
}
