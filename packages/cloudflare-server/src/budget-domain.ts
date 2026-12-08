export type Group = {
  id: string;
  name: string;
  income: number;
  hidden: number;
};
export type Category = {
  id: string;
  name: string;
  groupId: string;
  income: number;
  hidden: number;
};
export type Activity = { month: number; category: string; amount: number };
export type Allocation = Activity & { carryover: number | null };
export type Hold = { month: number; amount: number };
type Values = { budgeted: number; activity: number; balance: number };
export type Mode = 'envelope' | 'tracking';

function monthIndex(month: number) {
  return Math.floor(month / 100) * 12 + (month % 100) - 1;
}

export function validMonth(month: number) {
  return (
    Number.isInteger(month) &&
    month >= 190001 &&
    month <= 999912 &&
    month % 100 >= 1 &&
    month % 100 <= 12
  );
}

function sumValues(rows: readonly Values[]): Values {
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
export function projectMonth({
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
  groups: readonly Group[];
  categories: readonly Category[];
  allocations: readonly Allocation[];
  activity: readonly Activity[];
  holds: readonly Hold[];
}) {
  const target = monthIndex(month);
  const months = new Set([target]);
  function indexRows<T extends { month: number }>(
    rows: readonly T[],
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

export function formatBudgetMonth(month: number) {
  return `${Math.floor(month / 100)}-${String(month % 100).padStart(2, '0')}`;
}

export const maxBudgetAmount = 2 ** 51 - 1;
export const toBudget = 'to-budget';

// Only covering overspending or moving from To Budget requires a balance snapshot.
export function budgetMoveAmount(
  input: {
    from: string;
    to: string;
    action?: 'move' | 'cover';
    amount?: number;
  },
  budget?: ReturnType<typeof projectMonth>,
) {
  if (input.from === input.to) return 0;
  let amount = input.amount ?? 0;
  if (input.action === 'cover' || input.from === toBudget) {
    const available = budget?.summary.toBudget;
    if (!budget || available === undefined) return 0;
    const categories = new Map(
      budget.groups
        .filter(group => !group.income)
        .flatMap(group => group.categories.filter(category => !category.income))
        .map(category => [category.id, category.balance]),
    );
    const source =
      input.from === toBudget ? available : categories.get(input.from);
    const destination =
      input.to === toBudget ? available : categories.get(input.to);
    if (source === undefined || destination === undefined) return 0;
    amount =
      input.action === 'cover'
        ? Math.min(input.amount ?? Infinity, source, -destination)
        : Math.min(amount, source);
  }
  return Number.isSafeInteger(amount) && amount > 0 && amount <= maxBudgetAmount
    ? amount
    : 0;
}
