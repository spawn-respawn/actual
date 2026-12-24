import { budgetActivityTotals, monthEnd } from '#server/budget/budget-activity';
import type {
  CleanupRule,
  FundingTemplate,
} from '#server/budget/budget-automation-schema';
import {
  formatBudgetMonth,
  parseBudgetMonth,
  projectMonth,
  validMonth,
} from '#server/budget/budget-domain';
import type {
  Activity,
  Allocation,
  Group,
  Hold,
  Mode,
} from '#server/budget/budget-domain';
import { BudgetMutationError } from '#server/hosted-errors';

export type StateCategory = {
  id: string;
  name: string;
  groupId: string;
  income: boolean;
  hidden: boolean;
  groupHidden: boolean;
  goalDef: FundingTemplate[] | null;
  cleanupDef: CleanupRule[] | null;
  goalError: string | null;
  cleanupError: string | null;
};

export type LoadedSchedule = {
  id: string;
  name: string | null;
  completed: boolean;
  conditions: unknown[];
  actions: unknown[];
  ruleError: string | null;
};

type AllocationRecord = {
  key: string;
  month: number;
  category: string;
  row: Record<string, unknown>;
};

type MonthProjection = ReturnType<typeof projectMonth>;
type ProjectedCategory =
  MonthProjection['groups'][number]['categories'][number];
type CachedProjection = {
  data: MonthProjection;
  categories: Map<string, ProjectedCategory>;
};

type LoadedData = {
  mode: Mode;
  hideDecimal: boolean;
  currencyDecimals: number;
  groups: Group[];
  categories: StateCategory[];
  allocations: AllocationRecord[];
  activity: Activity[];
  holds: Hold[];
  cleanupGroups: Map<string, string>;
  schedules: LoadedSchedule[];
  revision: number;
};

function readJson<T>(value: string | null, fallback: T): T {
  if (value === null) return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

function parseArray<T>(value: string | null): T[] | null {
  if (value === null) return null;
  const parsed: unknown = readJson<unknown>(value, null);
  return Array.isArray(parsed) ? (parsed as T[]) : null;
}

function parseRuleValue(value: unknown): unknown[] {
  if (typeof value === 'string') {
    try {
      const parsed: unknown = JSON.parse(value);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return Array.isArray(value) ? value : [];
}

function parseScheduleRow(rowJson: string) {
  const parsed: unknown = readJson<unknown>(rowJson, null);
  return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
    ? (parsed as Record<string, unknown>)
    : null;
}

export function monthNumber(month: string) {
  const parsed = parseBudgetMonth(month);
  if (parsed === null) throw new RangeError(`Invalid month: ${month}`);
  return parsed;
}

export function toMonthString(month: number) {
  return formatBudgetMonth(month);
}

function monthParts(month: string) {
  const [year, value] = month.split('-').map(Number);
  return { year, month: value };
}

export function addMonths(month: string, count: number) {
  const { year, month: value } = monthParts(month);
  const date = new Date(Date.UTC(year, value - 1 + count, 1));
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
}

export function subMonths(month: string, count: number) {
  return addMonths(month, -count);
}

export function nextMonth(month: string) {
  return addMonths(month, 1);
}

export function prevMonth(month: string) {
  return addMonths(month, -1);
}

export function monthStartDay(month: string) {
  return `${month}-01`;
}

export function parseDay(day: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!match) throw new RangeError(`Invalid day: ${day}`);
  const date = new Date(
    Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])),
  );
  if (date.toISOString().slice(0, 10) !== day) {
    throw new RangeError(`Invalid day: ${day}`);
  }
  return date;
}

export function dayFromDate(date: Date) {
  return date.toISOString().slice(0, 10);
}

function calendarDate(value: string) {
  return value.length === 7 ? parseDay(monthStartDay(value)) : parseDay(value);
}

export function addDays(day: string, count: number) {
  const date = calendarDate(day);
  date.setUTCDate(date.getUTCDate() + count);
  return dayFromDate(date);
}

export function subDays(day: string, count: number) {
  return addDays(day, -count);
}

export function addWeeks(day: string, count: number) {
  return addDays(day, count * 7);
}

export function addMonthsToDay(day: string, count: number) {
  const date = calendarDate(day);
  const target = new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + count, 1),
  );
  const lastDay = new Date(
    Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0),
  ).getUTCDate();
  target.setUTCDate(Math.min(date.getUTCDate(), lastDay));
  return dayFromDate(target);
}

export function differenceInCalendarMonths(a: string, b: string) {
  const first = monthParts(a.slice(0, 7));
  const second = monthParts(b.slice(0, 7));
  return (first.year - second.year) * 12 + (first.month - second.month);
}

export function differenceInCalendarDays(a: string, b: string) {
  return Math.round(
    (calendarDate(a).getTime() - calendarDate(b).getTime()) / 86_400_000,
  );
}

function monthNumberFrom(value: string | number): number | null {
  if (typeof value === 'number') return validMonth(value) ? value : null;
  return parseBudgetMonth(value);
}

function recordKey(month: number, category: string) {
  return `${month}-${category}`;
}

const zeroDecimalCurrencies = new Set(['IRR', 'JPY', 'KRW']);

function currencyDecimalPlaces(code: string) {
  return zeroDecimalCurrencies.has(code.toUpperCase()) ? 0 : 2;
}

function allocationAmount(row: Record<string, unknown>) {
  return typeof row.amount === 'number' && Number.isFinite(row.amount)
    ? row.amount
    : 0;
}

function allocationCarryover(row: Record<string, unknown>) {
  return row.carryover === 1 || row.carryover === true
    ? 1
    : row.carryover === 0 || row.carryover === false
      ? 0
      : null;
}

export class BudgetTemplateState {
  readonly mode: Mode;
  readonly month: string;
  readonly monthNumber: number;
  readonly today: string;
  readonly currentMonth: string;
  readonly hideDecimal: boolean;
  readonly currencyDecimals: number;
  readonly groups: Group[];
  readonly categories: StateCategory[];
  readonly categoriesById: Map<string, StateCategory>;
  readonly cleanupGroups: Map<string, string>;
  readonly schedules: LoadedSchedule[];
  readonly revision: number;
  private readonly allocationsByKey: Map<string, AllocationRecord>;
  private readonly allocationsByMonthCategory: Map<string, AllocationRecord>;
  private readonly activity: Activity[];
  private readonly holds: Hold[];
  private readonly projectionCache = new Map<number, CachedProjection>();
  private readonly dirty = new Map<string, AllocationRecord>();

  constructor(db: D1Database, month: string, today: Date, data: LoadedData) {
    this.db = db;
    this.mode = data.mode;
    this.month = month;
    this.monthNumber = monthNumber(month);
    this.today = dayFromDate(today);
    this.currentMonth = this.today.slice(0, 7);
    this.hideDecimal = data.hideDecimal;
    this.currencyDecimals = data.currencyDecimals;
    this.groups = data.groups;
    this.categories = data.categories;
    this.categoriesById = new Map(
      data.categories.map(category => [category.id, category]),
    );
    this.cleanupGroups = data.cleanupGroups;
    this.schedules = data.schedules;
    this.revision = data.revision;
    this.activity = data.activity;
    this.holds = data.holds;
    this.allocationsByKey = new Map();
    this.allocationsByMonthCategory = new Map();
    for (const record of data.allocations) {
      this.allocationsByKey.set(record.key, record);
      this.allocationsByMonthCategory.set(
        `${record.month}:${record.category}`,
        record,
      );
    }
  }

  private readonly db: D1Database;

  private project(month: string | number): CachedProjection {
    const target = monthNumberFrom(month);
    if (target === null) throw new RangeError('Invalid budget month');
    const cached = this.projectionCache.get(target);
    if (cached) return cached;
    const allocations: Allocation[] = [];
    for (const record of this.allocationsByMonthCategory.values()) {
      allocations.push({
        month: record.month,
        category: record.category,
        amount: allocationAmount(record.row),
        carryover: allocationCarryover(record.row),
      });
    }
    const data = projectMonth({
      mode: this.mode,
      month: target,
      groups: this.groups,
      categories: this.categories.map(category => ({
        id: category.id,
        name: category.name,
        groupId: category.groupId,
        income: category.income ? 1 : 0,
        hidden: category.hidden ? 1 : 0,
      })),
      allocations,
      activity: this.activity,
      holds: this.holds,
    });
    const categories = new Map<string, ProjectedCategory>();
    for (const group of data.groups) {
      for (const category of group.categories) {
        categories.set(category.id, category);
      }
    }
    const projection = { data, categories };
    this.projectionCache.set(target, projection);
    return projection;
  }

  private categoryValue(
    projection: CachedProjection,
    categoryId: string,
    field: 'budgeted' | 'activity' | 'balance',
  ) {
    return projection.categories.get(categoryId)?.[field] ?? 0;
  }

  getSheetValue(month: string | number, cell: string) {
    const projection = this.project(month);
    const data = projection.data;
    switch (cell) {
      case 'to-budget':
        return data.summary.toBudget ?? 0;
      case 'available-funds':
        return data.summary.available ?? 0;
      case 'last-month-overspent':
        return data.summary.lastMonthOverspent ?? 0;
      case 'from-last-month':
        return data.summary.fromLastMonth ?? 0;
      case 'buffered':
      case 'buffered-selected':
        return this.mode === 'envelope' ? (data.summary.held ?? 0) : 0;
      case 'total-budgeted':
        return this.mode === 'envelope'
          ? -data.totals.budgeted
          : data.totals.budgeted;
      case 'total-spent':
        return data.totals.activity;
      case 'total-leftover':
        return data.totals.balance;
      case 'total-income':
        return data.summary.income;
      case 'total-budget-income':
        return data.summary.budgetedIncome ?? 0;
      case 'total-saved':
        return data.summary.budgetedSavings ?? 0;
      case 'real-saved':
        return data.summary.actualSavings ?? 0;
      default:
        break;
    }
    if (cell.startsWith('budget-')) {
      return this.categoryValue(
        projection,
        cell.slice('budget-'.length),
        'budgeted',
      );
    }
    if (cell.startsWith('sum-amount-')) {
      return this.categoryValue(
        projection,
        cell.slice('sum-amount-'.length),
        'activity',
      );
    }
    if (cell.startsWith('leftover-')) {
      return this.categoryValue(
        projection,
        cell.slice('leftover-'.length),
        'balance',
      );
    }
    if (cell.startsWith('goal-')) {
      const goal = this.getRawGoal(month, cell.slice('goal-'.length));
      return goal ?? 0;
    }
    return 0;
  }

  getSheetBoolean(month: string | number, cell: string) {
    if (cell.startsWith('carryover-')) {
      return this.getCarryover(month, cell.slice('carryover-'.length));
    }
    return false;
  }

  getRawGoal(month: string | number, categoryId: string) {
    const target = monthNumberFrom(month);
    if (target === null) return null;
    const row = this.allocationsByMonthCategory.get(
      `${target}:${categoryId}`,
    )?.row;
    const goal = row?.goal;
    return typeof goal === 'number' && Number.isFinite(goal) ? goal : null;
  }

  hasGoalFields(month: string | number, categoryId: string) {
    const target = monthNumberFrom(month);
    if (target === null) return false;
    const row = this.allocationsByMonthCategory.get(
      `${target}:${categoryId}`,
    )?.row;
    if (!row) return false;
    return (
      (typeof row.goal === 'number' && Number.isFinite(row.goal)) ||
      (typeof row.long_goal === 'number' && Number.isFinite(row.long_goal))
    );
  }

  getCarryover(month: string | number, categoryId: string) {
    const target = monthNumberFrom(month);
    if (target === null) return false;
    const row = this.allocationsByMonthCategory.get(
      `${target}:${categoryId}`,
    )?.row;
    return row ? allocationCarryover(row) === 1 : false;
  }

  getFirstActivityMonth(categoryId: string, endMonth: string) {
    const end = monthNumber(endMonth);
    let earliest: number | null = null;
    for (const record of this.allocationsByKey.values()) {
      if (record.category !== categoryId || record.month > end) continue;
      if (earliest === null || record.month < earliest) {
        earliest = record.month;
      }
    }
    for (const entry of this.activity) {
      if (entry.category !== categoryId || entry.month > end) continue;
      if (earliest === null || entry.month < earliest) {
        earliest = entry.month;
      }
    }
    return earliest === null ? null : toMonthString(earliest);
  }

  private findRecord(month: number, category: string) {
    return this.allocationsByMonthCategory.get(`${month}:${category}`);
  }

  private nextKey(month: number, category: string) {
    const preferred = recordKey(month, category);
    if (!this.allocationsByKey.has(preferred)) return preferred;
    const suffix = crypto.randomUUID();
    return `${preferred}-${suffix}`;
  }

  private markDirty(record: AllocationRecord) {
    this.dirty.set(record.key, record);
    this.projectionCache.clear();
  }

  setBudget(categoryId: string, month: string, amount: number) {
    if (!Number.isFinite(amount) || !Number.isSafeInteger(Math.round(amount))) {
      throw new BudgetMutationError({
        kind: 'invalid',
        message: 'Invalid budget amount',
      });
    }
    const target = monthNumber(month);
    const value = Math.round(amount);
    const existing = this.findRecord(target, categoryId);
    if (existing) {
      existing.row.amount = value;
      this.markDirty(existing);
      return;
    }
    const key = this.nextKey(target, categoryId);
    const record: AllocationRecord = {
      key,
      month: target,
      category: categoryId,
      row: {
        id: key,
        month: target,
        category: categoryId,
        amount: value,
      },
    };
    this.allocationsByKey.set(key, record);
    this.allocationsByMonthCategory.set(`${target}:${categoryId}`, record);
    this.markDirty(record);
  }

  setGoal(
    categoryId: string,
    month: string,
    goal: number | null,
    longGoal: number | null,
  ) {
    const target = monthNumber(month);
    const existing = this.findRecord(target, categoryId);
    if (existing) {
      existing.row.goal = goal;
      existing.row.long_goal = longGoal;
      this.markDirty(existing);
      return;
    }
    const key = this.nextKey(target, categoryId);
    const record: AllocationRecord = {
      key,
      month: target,
      category: categoryId,
      row: {
        id: key,
        month: target,
        category: categoryId,
        goal,
        long_goal: longGoal,
      },
    };
    this.allocationsByKey.set(key, record);
    this.allocationsByMonthCategory.set(`${target}:${categoryId}`, record);
    this.markDirty(record);
  }

  async flush(): Promise<'ok' | 'conflict'> {
    if (this.dirty.size === 0) return 'ok';
    const table = this.mode === 'tracking' ? 'reflect_budgets' : 'zero_budgets';
    const rows = [...this.dirty.values()].map(record => ({
      key: record.key,
      row_json: JSON.stringify(record.row),
    }));
    const results = await this.db.batch([
      this.db
        .prepare(`INSERT INTO budget_records (table_name, record_key, row_json)
        SELECT ?1, json_extract(value, '$.key'), json_extract(value, '$.row_json')
        FROM json_each(?2)
        WHERE EXISTS (SELECT 1 FROM budget_revisions WHERE id = 'hosted-budget' AND revision = ?3)
        ON CONFLICT (table_name, record_key) DO UPDATE SET row_json = excluded.row_json`)
        .bind(table, JSON.stringify(rows), this.revision),
      this.db
        .prepare(`UPDATE budget_revisions SET revision = revision + 1
        WHERE id = 'hosted-budget' AND revision = ?`)
        .bind(this.revision),
    ]);
    if (results[1].meta.changes !== 1) return 'conflict';
    this.dirty.clear();
    return 'ok';
  }
}

export async function loadBudgetTemplateState(
  db: D1Database,
  month: string,
  today = new Date(),
): Promise<BudgetTemplateState> {
  const targetMonth = parseBudgetMonth(month);
  if (targetMonth === null) throw new RangeError('Invalid budget month');
  const modeRow = await db
    .prepare(`SELECT json_extract(row_json, '$.value') AS value
      FROM budget_records WHERE table_name = 'preferences' AND record_key = 'budgetType'`)
    .first<{ value: string | null }>();
  const mode: Mode = modeRow?.value === 'tracking' ? 'tracking' : 'envelope';
  const allocationsTable =
    mode === 'tracking' ? 'reflect_budgets' : 'zero_budgets';
  const [
    groupRows,
    categoryRows,
    allocationRows,
    activityRows,
    holdRows,
    cleanupGroupRows,
    scheduleRows,
    preferenceRows,
    revisionRows,
  ] = await db.batch([
    db.prepare(`SELECT id, name, is_income AS income, hidden
      FROM budget_category_groups WHERE tombstone = 0
      ORDER BY is_income, sort_order, id`),
    db.prepare(`SELECT c.id, c.name, c.category_group_id AS groupId,
        c.is_income AS income, c.hidden, g.hidden AS groupHidden,
        c.goal_def, c.cleanup_def
      FROM budget_categories c
      JOIN budget_category_groups g ON g.id = c.category_group_id
      WHERE c.tombstone = 0 AND g.tombstone = 0
      ORDER BY c.sort_order, c.id`),
    db
      .prepare(`SELECT record_key AS key, row_json
        FROM budget_records
        WHERE table_name = ?
          AND CAST(json_extract(row_json, '$.month') AS INTEGER) <= ?
        ORDER BY CAST(json_extract(row_json, '$.month') AS INTEGER), record_key`)
      .bind(allocationsTable, targetMonth),
    budgetActivityTotals(db, monthEnd(targetMonth)),
    db.prepare(`SELECT CAST(REPLACE(json_extract(row_json, '$.id'), '-', '') AS INTEGER) AS month,
        COALESCE(json_extract(row_json, '$.buffered'), 0) AS amount
      FROM budget_records WHERE table_name = 'zero_budget_months'`),
    db.prepare(`SELECT record_key AS id, json_extract(row_json, '$.name') AS name
      FROM budget_records WHERE table_name = 'cleanup_groups'
        AND COALESCE(json_extract(row_json, '$.tombstone'), 0) = 0
      ORDER BY record_key`),
    db.prepare(`SELECT s.record_key AS id, s.row_json AS schedule,
        r.row_json AS rule
      FROM budget_records s
      LEFT JOIN budget_records r ON r.table_name = 'rules'
        AND r.record_key = json_extract(s.row_json, '$.rule')
      WHERE s.table_name = 'schedules'
        AND COALESCE(json_extract(s.row_json, '$.tombstone'), 0) = 0
      ORDER BY s.record_key`),
    db.prepare(`SELECT record_key AS id, json_extract(row_json, '$.value') AS value
      FROM budget_records WHERE table_name = 'preferences'
        AND record_key IN ('hideFraction', 'defaultCurrencyCode')`),
    db.prepare(
      "SELECT revision FROM budget_revisions WHERE id = 'hosted-budget'",
    ),
  ]);

  const groups = (
    groupRows.results as Array<{
      id: string;
      name: string;
      income: number;
      hidden: number;
    }>
  ).map(group => ({
    id: group.id,
    name: group.name,
    income: Number(group.income) || 0,
    hidden: Number(group.hidden) || 0,
  }));

  const categories: StateCategory[] = (
    categoryRows.results as Array<{
      id: string;
      name: string;
      groupId: string;
      income: number;
      hidden: number;
      groupHidden: number;
      goal_def: string | null;
      cleanup_def: string | null;
    }>
  ).map(row => {
    let goalDef: FundingTemplate[] | null = null;
    let goalError: string | null = null;
    if (row.goal_def !== null) {
      const parsed = parseArray<FundingTemplate>(row.goal_def);
      if (parsed === null) goalError = 'Invalid stored funding templates';
      else if (parsed.length > 0) goalDef = parsed;
    }
    let cleanupDef: CleanupRule[] | null = null;
    let cleanupError: string | null = null;
    if (row.cleanup_def !== null) {
      const parsed = parseArray<CleanupRule>(row.cleanup_def);
      if (parsed === null) cleanupError = 'Invalid stored cleanup rules';
      else if (parsed.length > 0) cleanupDef = parsed;
    }
    return {
      id: row.id,
      name: row.name,
      groupId: row.groupId,
      income: Boolean(row.income),
      hidden: Boolean(row.hidden),
      groupHidden: Boolean(row.groupHidden),
      goalDef,
      cleanupDef,
      goalError,
      cleanupError,
    };
  });

  const allocations: AllocationRecord[] = [];
  for (const row of allocationRows.results as Array<{
    key: string;
    row_json: string;
  }>) {
    const parsed: unknown = readJson<unknown>(row.row_json, null);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      continue;
    }
    const data = parsed as Record<string, unknown>;
    const value = Number(data.month);
    const category = data.category;
    if (!validMonth(value) || typeof category !== 'string') continue;
    allocations.push({
      key: row.key,
      month: value,
      category,
      row: data,
    });
  }

  const activity = (
    activityRows.results as Array<{
      month: number | string;
      category: string;
      amount: number | string;
    }>
  ).map(row => ({
    month: Number(row.month),
    category: row.category,
    amount: Number(row.amount) || 0,
  }));

  const holds = (
    holdRows.results as Array<{
      month: number | string;
      amount: number | string;
    }>
  ).map(row => ({
    month: Number(row.month),
    amount: Number(row.amount) || 0,
  }));

  const cleanupGroups = new Map(
    (
      cleanupGroupRows.results as Array<{
        id: string;
        name: string | null;
      }>
    )
      .filter(row => typeof row.name === 'string')
      .map(row => [row.id, row.name as string]),
  );

  const schedules: LoadedSchedule[] = (
    scheduleRows.results as Array<{
      id: string;
      schedule: string;
      rule: string | null;
    }>
  ).flatMap(row => {
    const schedule = parseScheduleRow(row.schedule);
    if (!schedule) return [];
    const rule = row.rule ? parseScheduleRow(row.rule) : null;
    const conditions = rule ? parseRuleValue(rule.conditions) : [];
    const actions = rule ? parseRuleValue(rule.actions) : [];
    return [
      {
        id: row.id,
        name: typeof schedule.name === 'string' ? schedule.name.trim() : null,
        completed: Boolean(schedule.completed),
        conditions,
        actions,
        ruleError: rule ? null : 'Missing schedule rule',
      },
    ];
  });

  const preferences = new Map(
    (
      preferenceRows.results as Array<{
        id: string;
        value: unknown;
      }>
    ).map(row => [row.id, row.value]),
  );
  const hideFraction = preferences.get('hideFraction');
  const currencyCode = preferences.get('defaultCurrencyCode');
  const currencyDecimals = currencyDecimalPlaces(
    typeof currencyCode === 'string' ? currencyCode : '',
  );
  const revisionRow = revisionRows.results[0] as
    | { revision?: number }
    | undefined;
  const revision =
    typeof revisionRow?.revision === 'number' ? revisionRow.revision : 0;

  return new BudgetTemplateState(db, month, today, {
    mode,
    hideDecimal: hideFraction === true || hideFraction === 'true',
    currencyDecimals,
    groups,
    categories,
    allocations,
    activity,
    holds,
    cleanupGroups,
    schedules,
    revision,
  });
}
