import type { RecurConfig } from '@actual-app/core/types/schedule-recurrence';

import { parseBudgetMonth, readBudgetMonth } from '#server/budget/budget-month';
import { parseLedgerDate } from '#server/budget/ledger-transfers';
import { runRules } from '#server/budget/rule-management';
import { nextOccurrence } from '#server/budget/schedule-post';
import { BudgetMutationError } from '#server/hosted-errors';

function scheduledAmount(value: unknown): number {
  if (typeof value === 'number') return value;
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const num1 = (value as Record<string, unknown>).num1;
    const num2 = (value as Record<string, unknown>).num2;
    if (typeof num1 === 'number' && typeof num2 === 'number') {
      return Math.round((num1 + num2) / 2);
    }
  }
  return 0;
}

const UNASSIGNED_ACCOUNT_ID = '__unassigned_schedule__';
const TRACKING_ACCOUNT_ID = 'tracking-budget';
const TRACKING_ACCOUNT_NAME = 'Tracking Budget';

type Condition = {
  field?: string;
  op?: string;
  value?: unknown;
  type?: string;
  options?: Record<string, unknown>;
  customName?: string;
};

type Account = {
  id: string;
  name: string;
  closed: number;
  offbudget: number;
  balance_current: number;
};

type Payee = {
  id: string;
  name: string;
  transfer_acct: string | null;
};

type Category = {
  id: string;
  name: string;
  group: string | null;
};

type PublicTransaction = {
  id: string;
  account: string;
  payee?: string | null;
  payee_name?: string;
  category?: string | null;
  amount: number;
  date: string;
  notes?: string | null;
  cleared?: boolean;
  reconciled?: boolean;
  imported_payee?: string | null;
  imported_id?: string | null;
  is_parent?: boolean;
  is_child?: boolean;
  transfer_id?: string | null;
  schedule?: string | null;
  tombstone?: boolean;
};

type Schedule = {
  id: string;
  name: string | null;
  next_date: string;
  posts_transaction: boolean;
  _conditions: Condition[];
  _payee: string | null;
  _account: string;
  _amount: number;
  _date: string | RecurConfig;
};

type Occurrence = {
  accountId: string;
  transaction: PublicTransaction;
  amount: number;
  payee: string;
  scheduleId: string;
  scheduleName: string;
};

type DateContext = {
  forecastStartDate: string;
  forecastEndDate: string;
  forecastDays: string[];
  firstForecastDate: string;
};

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function isoDate(value: number) {
  const text = String(value);
  return `${text.slice(0, 4)}-${text.slice(4, 6)}-${text.slice(6, 8)}`;
}

function addDays(date: string, count: number) {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + count);
  return value.toISOString().slice(0, 10);
}

function daysBetween(start: string, end: string) {
  const result: string[] = [];
  let day = start;
  for (let i = 0; i < 10000 && day <= end; i++) {
    result.push(day);
    day = addDays(day, 1);
  }
  return result;
}

function monthRange(start: string, end: string) {
  const result: string[] = [];
  const [startYear, startMonth] = start.split('-').map(Number);
  const [endYear, endMonth] = end.split('-').map(Number);
  let year = startYear;
  let month = startMonth;
  for (let i = 0; i < 2400; i++) {
    if (year > endYear || (year === endYear && month > endMonth)) break;
    result.push(`${year}-${String(month).padStart(2, '0')}`);
    month++;
    if (month > 12) {
      month = 1;
      year++;
    }
  }
  return result;
}

function buildDateContext(startDate?: string, endDate?: string): DateContext {
  const today = new Date().toISOString().slice(0, 10);
  const forecastStartDate = startDate || today;
  const forecastEndDate =
    endDate ||
    (() => {
      const date = new Date();
      date.setUTCMonth(date.getUTCMonth() + 12);
      return date.toISOString().slice(0, 10);
    })();
  return {
    forecastStartDate,
    forecastEndDate,
    forecastDays: daysBetween(forecastStartDate, forecastEndDate),
    firstForecastDate:
      forecastEndDate < today
        ? forecastStartDate
        : forecastStartDate > today
          ? forecastStartDate
          : today,
  };
}

function emptyForecast(context: DateContext) {
  return {
    dataPoints: [],
    lowestBalance: {
      date: context.forecastStartDate,
      balance: 0,
      accountId: '',
      accountName: '',
    },
    forecastStartDate: context.forecastStartDate,
    forecastEndDate: context.forecastEndDate,
  };
}

async function loadAccounts(db: D1Database): Promise<Account[]> {
  const { results } = await db
    .prepare(
      `SELECT a.id, a.name, a.closed, a.offbudget,
        COALESCE(SUM(t.amount), 0) AS balance_current
       FROM budget_accounts a
       LEFT JOIN budget_transactions t ON t.account_id = a.id
         AND t.tombstone = 0 AND t.pending = 0 AND t.is_child = 0
         AND t.date IS NOT NULL
       WHERE a.tombstone = 0
       GROUP BY a.id
       ORDER BY a.sort_order, a.name, a.id`,
    )
    .all<Account>();
  return results;
}

async function loadPayees(db: D1Database) {
  const { results } = await db
    .prepare(
      `SELECT id, name, transfer_acct FROM budget_payees WHERE tombstone = 0`,
    )
    .all<Payee>();
  return results;
}

async function loadCategories(db: D1Database) {
  const { results } = await db
    .prepare(
      `SELECT id, name, category_group_id AS "group" FROM budget_categories WHERE tombstone = 0`,
    )
    .all<Category>();
  return results;
}

function matchesCondition(
  condition: Condition,
  transaction: PublicTransaction,
  context: {
    accounts: Map<string, Account>;
    categories: Map<string, Category>;
    payees: Map<string, Payee>;
  },
): boolean {
  const field =
    condition.field === 'category_group' ? 'category_group' : condition.field;
  if (!field) return false;
  let actual: unknown;
  switch (field) {
    case 'account':
      actual = transaction.account;
      break;
    case 'payee':
      actual = transaction.payee ?? transaction.payee_name ?? null;
      break;
    case 'category':
      actual = transaction.category ?? null;
      break;
    case 'category_group':
      actual = transaction.category
        ? (context.categories.get(transaction.category)?.group ?? null)
        : null;
      break;
    case 'amount':
      actual = transaction.amount;
      break;
    case 'date':
      actual = transaction.date;
      break;
    case 'notes':
      actual = transaction.notes ?? '';
      break;
    case 'imported_payee':
      actual = transaction.imported_payee ?? '';
      break;
    case 'parent':
      actual = Boolean(transaction.is_parent);
      break;
    case 'transfer':
      actual = Boolean(transaction.transfer_id);
      break;
    case 'cleared':
      actual = Boolean(transaction.cleared);
      break;
    case 'reconciled':
      actual = Boolean(transaction.reconciled);
      break;
    default:
      actual = null;
  }
  const op = condition.op;
  const expected = condition.value;
  if (field === 'account' && (op === 'onBudget' || op === 'offBudget')) {
    const account = context.accounts.get(String(actual));
    if (!account) return false;
    return op === 'onBudget'
      ? account.offbudget === 0
      : account.offbudget === 1;
  }
  if (op === 'is' || op === 'isNot') {
    let matches: boolean;
    if (condition.type === 'string' || typeof expected === 'string') {
      const left = actual == null ? '' : String(actual).toLowerCase();
      const right = expected == null ? '' : String(expected).toLowerCase();
      matches = left === right;
    } else {
      matches = actual === expected;
    }
    return op === 'is' ? matches : !matches;
  }
  if (op === 'oneOf' || op === 'notOneOf') {
    if (!Array.isArray(expected)) return false;
    const matches = expected.includes(actual);
    return op === 'oneOf' ? matches : !matches;
  }
  if (op === 'contains' || op === 'doesNotContain') {
    const left = String(actual ?? '').toLowerCase();
    const right = String(expected ?? '').toLowerCase();
    const matches = left.includes(right);
    return op === 'contains' ? matches : !matches;
  }
  if (op === 'matches' && typeof expected === 'string') {
    try {
      return new RegExp(expected, 'i').test(String(actual ?? ''));
    } catch {
      return false;
    }
  }
  if (op === 'gt' || op === 'gte' || op === 'lt' || op === 'lte') {
    if (typeof actual !== 'number' || typeof expected !== 'number') {
      return false;
    }
    if (op === 'gt') return actual > expected;
    if (op === 'gte') return actual >= expected;
    if (op === 'lt') return actual < expected;
    return actual <= expected;
  }
  if (op === 'isbetween' && record(expected)) {
    const low = Number(expected.num1);
    const high = Number(expected.num2);
    return (
      typeof actual === 'number' &&
      Number.isFinite(low) &&
      Number.isFinite(high) &&
      actual >= Math.min(low, high) &&
      actual <= Math.max(low, high)
    );
  }
  if (op === 'isapprox') {
    if (field === 'date' && typeof actual === 'string') {
      const left = new Date(`${actual}T00:00:00Z`).getTime();
      const right = new Date(`${String(expected)}T00:00:00Z`).getTime();
      return (
        Number.isFinite(left) &&
        Number.isFinite(right) &&
        Math.abs(left - right) <= 2 * 86400000
      );
    }
    if (typeof actual === 'number' && typeof expected === 'number') {
      return (
        Math.abs(actual - expected) <= Math.round(Math.abs(expected) * 0.075)
      );
    }
  }
  if (op === 'hasTags' || op === 'hasAnyTag') {
    const tags = String(expected ?? '')
      .split(/\s+/)
      .map(tag => tag.replace(/^#/, ''))
      .filter(Boolean);
    const note = String(actual ?? '').toLowerCase();
    const matched = tags.map(tag =>
      new RegExp(
        `(?<!#)${tag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:\\s|#|$)`,
        'i',
      ).test(note),
    );
    return op === 'hasTags' ? matched.every(Boolean) : matched.some(Boolean);
  }
  return false;
}

function matchesConditions(
  conditions: Condition[],
  conditionsOp: 'and' | 'or',
  transaction: PublicTransaction,
  context: {
    accounts: Map<string, Account>;
    categories: Map<string, Category>;
    payees: Map<string, Payee>;
  },
) {
  if (conditions.length === 0) return true;
  return conditionsOp === 'or'
    ? conditions.some(condition =>
        matchesCondition(condition, transaction, context),
      )
    : conditions.every(condition =>
        matchesCondition(condition, transaction, context),
      );
}

async function loadTransactions(
  db: D1Database,
  accountIds: string[] | undefined,
) {
  if (accountIds !== undefined && accountIds.length === 0) return [];
  const { results } = await db
    .prepare(
      `SELECT id, account_id AS account, payee_id AS payee,
        category_id AS category, amount, date, notes, cleared, reconciled,
        imported_description AS imported_payee, financial_id AS imported_id,
        is_parent, is_child, transferred_id AS transfer_id, schedule, tombstone
       FROM budget_transactions
       WHERE tombstone = 0 AND pending = 0 AND is_child = 0 AND date IS NOT NULL
       ORDER BY date, id`,
    )
    .all<Record<string, unknown>>();
  return results
    .filter(row => !accountIds || accountIds.includes(String(row.account)))
    .map(row => ({
      id: String(row.id),
      account: String(row.account),
      payee: row.payee == null ? null : String(row.payee),
      category: row.category == null ? null : String(row.category),
      amount: Number(row.amount ?? 0),
      date: isoDate(Number(row.date)),
      notes: row.notes == null ? null : String(row.notes),
      cleared: Boolean(row.cleared),
      reconciled: Boolean(row.reconciled),
      imported_payee:
        row.imported_payee == null ? null : String(row.imported_payee),
      imported_id: row.imported_id == null ? null : String(row.imported_id),
      is_parent: Boolean(row.is_parent),
      is_child: Boolean(row.is_child),
      transfer_id: row.transfer_id == null ? null : String(row.transfer_id),
      schedule: row.schedule == null ? null : String(row.schedule),
    })) satisfies PublicTransaction[];
}

async function loadSchedules(db: D1Database): Promise<Schedule[]> {
  const { results } = await db
    .prepare(
      `SELECT s.record_key AS id, json_extract(s.row_json, '$.name') AS name,
        coalesce(json_extract(s.row_json, '$.posts_transaction'), 0) AS posts_transaction,
        CASE WHEN json_extract(n.row_json, '$.local_next_date_ts') = json_extract(n.row_json, '$.base_next_date_ts')
          THEN json_extract(n.row_json, '$.local_next_date') ELSE json_extract(n.row_json, '$.base_next_date') END AS next_date,
        r.row_json AS rule
       FROM budget_records s
       JOIN budget_records r ON r.table_name = 'rules'
         AND r.record_key = json_extract(s.row_json, '$.rule')
         AND coalesce(json_extract(r.row_json, '$.tombstone'), 0) = 0
       LEFT JOIN budget_records n ON n.table_name = 'schedules_next_date'
         AND json_extract(n.row_json, '$.schedule_id') = s.record_key
         AND coalesce(json_extract(n.row_json, '$.tombstone'), 0) = 0
       WHERE s.table_name = 'schedules'
         AND coalesce(json_extract(s.row_json, '$.tombstone'), 0) = 0
         AND coalesce(json_extract(s.row_json, '$.completed'), 0) = 0`,
    )
    .all<{
      id: string;
      name: string | null;
      posts_transaction: number;
      next_date: number | null;
      rule: string;
    }>();
  const schedules: Schedule[] = [];
  for (const row of results) {
    if (row.next_date == null) continue;
    let rule: Record<string, unknown>;
    try {
      rule = JSON.parse(row.rule) as Record<string, unknown>;
    } catch {
      continue;
    }
    const rawConditions = rule.conditions;
    let conditions: Condition[];
    try {
      conditions =
        typeof rawConditions === 'string'
          ? (JSON.parse(rawConditions) as Condition[])
          : Array.isArray(rawConditions)
            ? (rawConditions as Condition[])
            : [];
    } catch {
      continue;
    }
    const payee = conditions.find(
      condition =>
        condition.op === 'is' &&
        (condition.field === 'payee' || condition.field === 'description'),
    );
    const account = conditions.find(
      condition =>
        condition.op === 'is' &&
        (condition.field === 'account' || condition.field === 'acct'),
    );
    const amount = conditions.find(
      condition =>
        (condition.op === 'is' ||
          condition.op === 'isapprox' ||
          condition.op === 'isbetween') &&
        condition.field === 'amount',
    );
    const date = conditions.find(
      condition =>
        (condition.op === 'is' || condition.op === 'isapprox') &&
        condition.field === 'date',
    );
    if (!amount || !date || amount.value == null || date.value == null) {
      continue;
    }
    schedules.push({
      id: row.id,
      name: row.name,
      next_date: isoDate(row.next_date),
      posts_transaction: Boolean(row.posts_transaction),
      _conditions: conditions,
      _payee: typeof payee?.value === 'string' ? payee.value : null,
      _account:
        typeof account?.value === 'string' && account.value
          ? account.value
          : UNASSIGNED_ACCOUNT_ID,
      _amount: scheduledAmount(amount.value),
      _date: date.value as string | RecurConfig,
    });
  }
  return schedules;
}

function futureOccurrenceDates(schedule: Schedule, endDate: string) {
  if (typeof schedule._date === 'string') {
    return schedule._date <= endDate ? [schedule._date] : [];
  }
  const dates: string[] = [schedule.next_date];
  const seen = new Set(dates);
  const endNumeric = parseLedgerDate(endDate);
  if (endNumeric === null) return dates;
  let day = parseLedgerDate(schedule.next_date);
  if (day === null) return [];
  for (let i = 0; i < 10000; i++) {
    const next = nextOccurrence(schedule._date, day + 1);
    if (next === null || next > endNumeric) break;
    const iso = isoDate(next);
    if (seen.has(iso)) {
      day = next;
      continue;
    }
    dates.push(iso);
    seen.add(iso);
    day = next;
  }
  return dates;
}

function matchesPostedOccurrence(
  schedule: Schedule,
  occurrenceDate: string,
  posted: PublicTransaction[],
) {
  const dateCondition = schedule._conditions.find(c => c.field === 'date');
  let start = occurrenceDate;
  if (dateCondition?.op !== 'is' && !schedule.posts_transaction) {
    start = addDays(occurrenceDate, -2);
  }
  return posted.some(
    transaction =>
      transaction.schedule === schedule.id &&
      transaction.date >= start &&
      transaction.date <= occurrenceDate,
  );
}

async function buildOccurrences(
  db: D1Database,
  schedules: Schedule[],
  transactions: PublicTransaction[],
  accounts: Account[],
  endDate: string,
  includeUnassigned: boolean,
  payees: Payee[],
  conditions: Condition[],
  conditionsOp: 'and' | 'or',
  categories: Category[],
) {
  const accountsById = new Map(accounts.map(account => [account.id, account]));
  for (const account of accounts) accountsById.set(account.id, account);
  const categoriesById = new Map(
    categories.map(category => [category.id, category]),
  );
  const payeesById = new Map(payees.map(payee => [payee.id, payee]));
  const transferPayeeByAccount = new Map<string, Payee>();
  for (const payee of payees) {
    if (payee.transfer_acct) {
      transferPayeeByAccount.set(payee.transfer_acct, payee);
    }
  }
  const postedBySchedule = new Map<string, PublicTransaction[]>();
  for (const transaction of transactions) {
    if (!transaction.schedule) continue;
    const list = postedBySchedule.get(transaction.schedule) ?? [];
    list.push(transaction);
    postedBySchedule.set(transaction.schedule, list);
  }
  const occurrences: Occurrence[] = [];
  for (const schedule of schedules) {
    if (!includeUnassigned && schedule._account === UNASSIGNED_ACCOUNT_ID) {
      continue;
    }
    for (const occurrenceDate of futureOccurrenceDates(schedule, endDate)) {
      if (
        matchesPostedOccurrence(
          schedule,
          occurrenceDate,
          postedBySchedule.get(schedule.id) ?? [],
        )
      ) {
        continue;
      }
      const base: PublicTransaction = {
        id: `forecast-${schedule.id}-${occurrenceDate}`,
        account: schedule._account,
        amount: schedule._amount,
        payee: schedule._payee,
        date: occurrenceDate,
        schedule: schedule.id,
        cleared: false,
      };
      const source = (await runRules(
        db,
        base as Record<string, unknown>,
      )) as PublicTransaction;
      if (
        !matchesConditions(conditions, conditionsOp, source, {
          accounts: accountsById,
          categories: categoriesById,
          payees: payeesById,
        })
      ) {
        continue;
      }
      occurrences.push({
        accountId: source.account,
        transaction: source,
        amount: source.amount,
        payee: source.payee
          ? (payeesById.get(source.payee)?.name ?? '')
          : (schedule.name ?? 'Unknown'),
        scheduleId: schedule.id,
        scheduleName: schedule.name ?? 'Unknown',
      });
      if (source.account === UNASSIGNED_ACCOUNT_ID || source.payee == null) {
        continue;
      }
      const transferAccount = payeesById.get(source.payee)?.transfer_acct;
      if (!transferAccount || transferAccount === source.account) continue;
      const reversePayee = transferPayeeByAccount.get(source.account);
      const transfer: PublicTransaction = {
        id: `${source.id}-transfer`,
        account: transferAccount,
        amount: -source.amount,
        payee: reversePayee?.id ?? null,
        date: source.date,
        transfer_id: source.id,
        notes: source.notes ?? null,
        schedule: source.schedule ?? null,
        cleared: false,
      };
      const ruledTransfer = (await runRules(
        db,
        transfer as Record<string, unknown>,
      )) as PublicTransaction;
      if (
        !matchesConditions(conditions, conditionsOp, ruledTransfer, {
          accounts: accountsById,
          categories: categoriesById,
          payees: payeesById,
        })
      ) {
        continue;
      }
      const sourceAccount = accountsById.get(source.account);
      const transferAccountInfo = accountsById.get(transferAccount);
      if (
        sourceAccount &&
        transferAccountInfo &&
        sourceAccount.offbudget === transferAccountInfo.offbudget
      ) {
        source.category = null;
        ruledTransfer.category = null;
      }
      occurrences.push({
        accountId: transferAccount,
        transaction: ruledTransfer,
        amount: ruledTransfer.amount,
        payee: ruledTransfer.payee
          ? (payeesById.get(ruledTransfer.payee)?.name ?? '')
          : (schedule.name ?? 'Unknown'),
        scheduleId: schedule.id,
        scheduleName: schedule.name ?? 'Unknown',
      });
    }
  }
  return occurrences;
}

async function generateSchedulesForecast(
  db: D1Database,
  args: Record<string, unknown>,
) {
  const context = buildDateContext(
    typeof args.startDate === 'string' ? args.startDate : undefined,
    typeof args.endDate === 'string' ? args.endDate : undefined,
  );
  const conditions = Array.isArray(args.conditions)
    ? (args.conditions as Condition[]).filter(
        condition => !condition?.customName,
      )
    : [];
  const conditionsOp = args.conditionsOp === 'or' ? 'or' : 'and';
  const rawAccountIds = Array.isArray(args.accountIds)
    ? args.accountIds.filter((id): id is string => typeof id === 'string')
    : undefined;
  const allAccounts = await loadAccounts(db);
  const [payees, categories] = await Promise.all([
    loadPayees(db),
    loadCategories(db),
  ]);
  const accountsByIdForFilter = new Map(allAccounts.map(a => [a.id, a]));
  const categoriesById = new Map(categories.map(c => [c.id, c]));
  const payeesById = new Map(payees.map(p => [p.id, p]));
  const accountConditions = conditions.filter(c => c.field === 'account');
  const hasNonAccountCondition = conditions.some(c => c.field !== 'account');
  const canRestrictAccounts =
    conditions.length > 0 &&
    accountConditions.length > 0 &&
    (!hasNonAccountCondition || conditionsOp === 'and');
  let selectedAccounts = rawAccountIds
    ? allAccounts.filter(account => rawAccountIds.includes(account.id))
    : allAccounts;
  if (canRestrictAccounts) {
    const matchingIds = new Set(
      allAccounts
        .filter(account => {
          const matches = accountConditions.map(condition =>
            matchesCondition(
              condition,
              {
                id: account.id,
                account: account.id,
                amount: 0,
                date: '',
              },
              {
                accounts: accountsByIdForFilter,
                categories: categoriesById,
                payees: payeesById,
              },
            ),
          );
          return conditionsOp === 'or'
            ? matches.some(Boolean)
            : matches.every(Boolean);
        })
        .map(account => account.id),
    );
    selectedAccounts = selectedAccounts.filter(account =>
      matchingIds.has(account.id),
    );
  }
  const includeUnassigned = args.includeAccountlessSchedules === true;
  if (
    includeUnassigned &&
    !selectedAccounts.some(account => account.id === UNASSIGNED_ACCOUNT_ID)
  ) {
    selectedAccounts = [
      ...selectedAccounts,
      {
        id: UNASSIGNED_ACCOUNT_ID,
        name: '',
        closed: 0,
        offbudget: 0,
        balance_current: 0,
      },
    ];
  }
  if (selectedAccounts.length === 0) {
    return emptyForecast(context);
  }
  const transactions = (
    await loadTransactions(
      db,
      selectedAccounts.map(a => a.id),
    )
  ).filter(transaction =>
    matchesConditions(conditions, conditionsOp, transaction, {
      accounts: accountsByIdForFilter,
      categories: categoriesById,
      payees: payeesById,
    }),
  );
  const schedules = await loadSchedules(db);
  const occurrences = await buildOccurrences(
    db,
    schedules,
    transactions,
    selectedAccounts,
    context.forecastEndDate,
    includeUnassigned,
    payees,
    conditions,
    conditionsOp,
    categories,
  );
  const occurrencesByAccountDate = new Map<string, Occurrence[]>();
  for (const occurrence of occurrences) {
    if (
      occurrence.transaction.date < context.firstForecastDate ||
      occurrence.transaction.date > context.forecastEndDate
    ) {
      continue;
    }
    const key = `${occurrence.accountId}|${occurrence.transaction.date}`;
    const list = occurrencesByAccountDate.get(key) ?? [];
    list.push(occurrence);
    occurrencesByAccountDate.set(key, list);
  }
  const dataPoints: Array<{
    date: string;
    balance: number;
    accountId: string;
    accountName: string;
    transactions: Array<{
      amount: number;
      payee: string | null;
      scheduleId: string;
      scheduleName: string;
    }>;
  }> = [];
  for (const account of selectedAccounts) {
    const accountTransactions = transactions.filter(
      t => t.account === account.id,
    );
    let startingBalance = 0;
    const txsByDay = new Map<string, number>();
    for (const transaction of accountTransactions) {
      if (transaction.date < context.forecastStartDate) {
        startingBalance += transaction.amount;
      } else if (transaction.date <= context.forecastEndDate) {
        txsByDay.set(
          transaction.date,
          (txsByDay.get(transaction.date) ?? 0) + transaction.amount,
        );
      }
    }
    let running = startingBalance;
    for (const day of context.forecastDays) {
      const scheduleOccurrences =
        occurrencesByAccountDate.get(`${account.id}|${day}`) ?? [];
      running +=
        (txsByDay.get(day) ?? 0) +
        scheduleOccurrences.reduce((sum, item) => sum + item.amount, 0);
      dataPoints.push({
        date: day,
        balance: running,
        accountId: account.id,
        accountName: account.name,
        transactions: scheduleOccurrences.map(item => ({
          amount: item.amount,
          payee: item.payee,
          scheduleId: item.scheduleId,
          scheduleName: item.scheduleName,
        })),
      });
    }
  }
  dataPoints.sort((a, b) => a.date.localeCompare(b.date));
  const combinedByDate = new Map<string, number>();
  for (const point of dataPoints) {
    combinedByDate.set(
      point.date,
      (combinedByDate.get(point.date) ?? 0) + point.balance,
    );
  }
  let lowest = {
    date: context.forecastStartDate,
    balance: Infinity,
    accountId: '',
    accountName: '',
  };
  for (const [date, balance] of combinedByDate) {
    if (balance < lowest.balance) {
      lowest = { date, balance, accountId: '', accountName: '' };
    }
  }
  if (lowest.balance === Infinity) {
    lowest.balance = selectedAccounts.reduce(
      (sum, account) => sum + account.balance_current,
      0,
    );
  }
  return {
    dataPoints,
    lowestBalance: lowest,
    forecastStartDate: context.forecastStartDate,
    forecastEndDate: context.forecastEndDate,
  };
}

async function generateTrackingForecast(
  db: D1Database,
  args: Record<string, unknown>,
) {
  const preference = await db
    .prepare(
      "SELECT json_extract(row_json, '$.value') AS value FROM budget_records WHERE table_name = 'preferences' AND record_key = 'budgetType'",
    )
    .first<{ value: string | null }>();
  if (preference?.value !== 'tracking') {
    throw new BudgetMutationError({
      kind: 'invalid',
      message: 'Tracking budget forecasts require a Tracking Budget file.',
    });
  }
  const context = buildDateContext(
    typeof args.startDate === 'string' ? args.startDate : undefined,
    typeof args.endDate === 'string' ? args.endDate : undefined,
  );
  const accounts = await loadAccounts(db);
  let runningBalance = accounts.reduce(
    (sum, account) =>
      account.offbudget === 0 ? sum + account.balance_current : sum,
    0,
  );
  const months = monthRange(
    context.forecastStartDate.slice(0, 7),
    context.forecastEndDate.slice(0, 7),
  );
  const dataPoints = [];
  for (const month of months) {
    const numericMonth = parseBudgetMonth(month);
    if (numericMonth === null) continue;
    const budget = await readBudgetMonth(db, numericMonth);
    const summary = budget.summary;
    const budgetedIncome =
      'budgetedIncome' in summary && typeof summary.budgetedIncome === 'number'
        ? summary.budgetedIncome
        : 0;
    const budgetedExpenses = budget.totals.budgeted;
    runningBalance += budgetedIncome - budgetedExpenses;
    dataPoints.push({
      date: `${month}-${new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate().toString().padStart(2, '0')}`,
      balance: runningBalance,
      accountId: TRACKING_ACCOUNT_ID,
      accountName: TRACKING_ACCOUNT_NAME,
      transactions: [],
    });
  }
  const lowest = dataPoints.reduce(
    (current, point) => (point.balance < current.balance ? point : current),
    dataPoints[0] ?? {
      date: context.forecastStartDate,
      balance: runningBalance,
      accountId: TRACKING_ACCOUNT_ID,
      accountName: TRACKING_ACCOUNT_NAME,
      transactions: [],
    },
  );
  return {
    dataPoints,
    lowestBalance: {
      date: lowest.date,
      balance: lowest.balance,
      accountId: lowest.accountId,
      accountName: lowest.accountName,
    },
    forecastStartDate: context.forecastStartDate,
    forecastEndDate: context.forecastEndDate,
  };
}

export async function generateD1Forecast(
  db: D1Database,
  args: Record<string, unknown>,
) {
  if (args.source === 'tracking-budget') {
    return generateTrackingForecast(db, args);
  }
  return generateSchedulesForecast(db, args);
}
