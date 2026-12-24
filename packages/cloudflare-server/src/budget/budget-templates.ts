import {
  recurConfigToRSchedule,
  RSchedule,
} from '@actual-app/core/shared/schedule-recurrence';

import type { FundingTemplate } from '#server/budget/budget-automation-schema';
import {
  addDays,
  addMonths,
  addMonthsToDay,
  addWeeks,
  dayFromDate,
  differenceInCalendarDays,
  differenceInCalendarMonths,
  loadBudgetTemplateState,
  monthStartDay,
  nextMonth,
  parseDay,
  prevMonth,
  subDays,
  subMonths,
} from '#server/budget/budget-template-state';
import type {
  BudgetTemplateState,
  LoadedSchedule,
  StateCategory,
} from '#server/budget/budget-template-state';
import { BudgetMutationError } from '#server/hosted-errors';

function invalidTemplate(message: string): never {
  throw new BudgetMutationError({ kind: 'invalid', message });
}

export type TemplateNotification = {
  type?: 'message' | 'warning' | 'error';
  sticky?: boolean;
  message: string;
  pre?: string;
  count?: number;
  sourceCount?: number;
  sinkCount?: number;
};

export type DryRunCategoryResult = {
  budgeted: number;
  perTemplate: number[];
};

type ScheduleCondition = { field?: string; op?: string; value?: unknown };
type ScheduleTarget = {
  template: FundingTemplate;
  name: string;
  target: number;
  next_date_string: string;
  target_interval: number;
  target_frequency: string | undefined;
  num_months: number;
  completed: boolean;
  full: boolean;
  repeat: boolean;
};

const roundToInt = (amount: number, decimalPlaces: number) =>
  Math.round(amount * 10 ** decimalPlaces);

function redistributeBatch<T extends FundingTemplate>(
  perTemplateLocal: Map<FundingTemplate, number>,
  templates: FundingTemplate[],
  type: T['type'],
  weightOf: (template: T) => number,
) {
  const siblings = templates.filter(
    (template): template is T => template.type === type,
  );
  if (siblings.length < 2) return;
  let total = 0;
  for (const sibling of siblings) {
    total += perTemplateLocal.get(sibling) ?? 0;
    perTemplateLocal.set(sibling, 0);
  }
  if (total === 0) return;
  const totalWeight = siblings.reduce(
    (sum, sibling) => sum + weightOf(sibling),
    0,
  );
  let remaining = total;
  siblings.forEach((sibling, index) => {
    const isLast = index === siblings.length - 1;
    const share =
      totalWeight <= 0
        ? Math.round(total / siblings.length)
        : Math.round((total * weightOf(sibling)) / totalWeight);
    const allocated = Math.max(
      0,
      Math.min(isLast ? remaining : share, remaining),
    );
    perTemplateLocal.set(
      sibling,
      (perTemplateLocal.get(sibling) ?? 0) + allocated,
    );
    remaining -= allocated;
  });
}

export function distributeRemainder(
  templateContexts: TemplateContext[],
  availBudget: number,
) {
  let remainderContexts = templateContexts.filter(context =>
    context.hasRemainder(),
  );
  while (availBudget > 0 && remainderContexts.length > 0) {
    let remainderWeight = 0;
    for (const context of remainderContexts) {
      remainderWeight += context.getRemainderWeight();
    }
    const perWeight = availBudget / remainderWeight;
    const beforePass = availBudget;
    for (const context of remainderContexts) {
      availBudget -= context.runRemainder(availBudget, perWeight);
    }
    if (availBudget === beforePass) break;
    remainderContexts = templateContexts.filter(context =>
      context.hasRemainder(),
    );
  }
  return availBudget;
}

function getActiveSchedules(state: BudgetTemplateState) {
  return state.schedules.filter(
    (schedule): schedule is LoadedSchedule & { name: string } =>
      schedule.name !== null,
  );
}

function checkByAndScheduleAndSpend(
  templates: FundingTemplate[],
  month: string,
  state: BudgetTemplateState,
) {
  if (
    templates.filter(t => t.type === 'schedule' || t.type === 'by').length === 0
  ) {
    return;
  }
  const activeSchedules = getActiveSchedules(state);
  const scheduleIds = new Set(activeSchedules.map(schedule => schedule.id));
  const scheduleNames = new Set(
    activeSchedules.map(schedule => schedule.name.trim()),
  );
  for (const template of templates) {
    if (template.type !== 'schedule') continue;
    if (template.scheduleId) {
      if (!scheduleIds.has(template.scheduleId)) {
        throw invalidTemplate(
          `Schedule ${template.name ?? template.scheduleId} does not exist`,
        );
      }
    } else if (template.name) {
      if (!scheduleNames.has(template.name.trim())) {
        throw invalidTemplate(
          `Schedule ${template.name.trim()} does not exist`,
        );
      }
    } else {
      throw invalidTemplate('Schedule template has no scheduleId or name');
    }
  }
  const lowestPriority = Math.min(
    ...templates
      .filter(t => t.type === 'schedule' || t.type === 'by')
      .map(t => t.priority),
  );
  for (const template of templates) {
    if (
      (template.type === 'schedule' || template.type === 'by') &&
      template.priority !== lowestPriority
    ) {
      throw invalidTemplate(
        `Schedule and By templates must be the same priority level. Fix by setting all Schedule and By templates to priority level ${lowestPriority}`,
      );
    }
  }
  for (const template of templates) {
    if (template.type !== 'by' && template.type !== 'spend') continue;
    const range = differenceInCalendarMonths(template.month, month);
    if (range < 0 && !(template.repeat || template.annual)) {
      throw invalidTemplate(
        'Target month has passed, remove or update the target month',
      );
    }
  }
}

function checkPercentage(
  templates: FundingTemplate[],
  state: BudgetTemplateState,
) {
  const percentageTemplates = templates.filter(t => t.type === 'percentage');
  if (percentageTemplates.length === 0) return;
  const incomeCategories = state.categories.filter(category => category.income);
  const names = new Set(
    incomeCategories.map(category => category.name.toLowerCase()),
  );
  const ids = new Set(incomeCategories.map(category => category.id));
  const special = new Set(['all income', 'available funds']);
  for (const template of percentageTemplates) {
    if (template.type !== 'percentage') continue;
    const raw = template.category;
    const lowered = raw.toLowerCase();
    if (special.has(lowered) || names.has(lowered) || ids.has(raw)) continue;
    throw invalidTemplate(
      `Category "${raw}" is not found in available income categories`,
    );
  }
}

function checkTemplateNotes() {
  // Structured automations are validated when saved; the check action only
  // needs to report schedule/template interpretation problems at apply time.
  return null;
}

export class TemplateContext {
  readonly category: StateCategory;
  readonly state: BudgetTemplateState;
  private readonly month: string;
  private readonly currencyDecimals: number;
  private readonly templates: FundingTemplate[] = [];
  private readonly remainder: FundingTemplate[] = [];
  private readonly goals: FundingTemplate[] = [];
  private readonly priorities = new Set<number>();
  readonly hideDecimal: boolean;
  readonly skipAvailableClamp: boolean;
  private remainderWeight = 0;
  private toBudgetAmount = 0;
  private readonly perTemplateContribution = new Map<FundingTemplate, number>();
  private fullAmount: number | null = null;
  private isLongGoal: boolean | null = null;
  private goalAmount: number | null = null;
  private fromLastMonth = 0;
  private limitMet = false;
  private limitExcess = 0;
  private limitAmount = 0;
  private limitCheck = false;
  private limitHold = false;
  readonly previouslyBudgeted: number;

  constructor(
    templates: FundingTemplate[],
    category: StateCategory,
    month: string,
    state: BudgetTemplateState,
    budgeted: number,
    skipAvailableClamp = false,
  ) {
    this.category = category;
    this.state = state;
    this.month = month;
    this.currencyDecimals = state.currencyDecimals;
    this.hideDecimal = state.hideDecimal;
    this.skipAvailableClamp = skipAvailableClamp;
    this.previouslyBudgeted = budgeted;
    const previous = prevMonth(month);
    let fromLastMonth = state.getSheetValue(
      previous,
      `leftover-${category.id}`,
    );
    const carryover = state.getSheetBoolean(
      previous,
      `carryover-${category.id}`,
    );
    if (
      (fromLastMonth < 0 && !carryover) ||
      category.income ||
      (state.mode === 'tracking' && !carryover)
    ) {
      fromLastMonth = 0;
    }
    this.fromLastMonth = fromLastMonth;
    templates.forEach(template => {
      if (
        template.directive === 'template' &&
        template.type !== 'remainder' &&
        template.type !== 'limit'
      ) {
        this.templates.push(template);
        if (template.priority !== null) this.priorities.add(template.priority);
      } else if (
        template.directive === 'template' &&
        template.type === 'remainder'
      ) {
        this.remainder.push(template);
        this.remainderWeight += template.weight;
      } else if (template.directive === 'goal' && template.type === 'goal') {
        this.goals.push(template);
      }
    });
    this.checkLimit(templates);
    this.checkSpend();
    this.checkGoal();
  }

  static init(
    templates: FundingTemplate[],
    category: StateCategory,
    month: string,
    state: BudgetTemplateState,
    budgeted: number,
    skipAvailableClamp = false,
  ) {
    checkByAndScheduleAndSpend(templates, month, state);
    checkPercentage(templates, state);
    return new TemplateContext(
      templates,
      category,
      month,
      state,
      budgeted,
      skipAvailableClamp,
    );
  }

  private runGoal() {
    if (this.goals.length > 0) {
      if (this.isGoalOnly()) this.toBudgetAmount = this.previouslyBudgeted;
      this.isLongGoal = true;
      const goal = this.goals[0];
      this.goalAmount =
        goal.type === 'goal'
          ? roundToInt(goal.amount, this.currencyDecimals)
          : null;
      return;
    }
    this.goalAmount = this.fullAmount;
  }

  private checkLimit(templates: FundingTemplate[]) {
    for (const template of templates) {
      if (
        template.type !== 'simple' &&
        template.type !== 'periodic' &&
        template.type !== 'limit' &&
        template.type !== 'remainder'
      ) {
        continue;
      }
      const limitDef =
        template.type === 'limit'
          ? template
          : template.limit !== undefined
            ? template.limit
            : null;
      if (!limitDef) continue;
      if (this.limitCheck) {
        throw invalidTemplate('Only one `up to` allowed per category');
      }
      if (limitDef.period === 'daily') {
        const numDays = differenceInCalendarDays(
          addMonths(this.month, 1),
          this.month,
        );
        this.limitAmount +=
          roundToInt(limitDef.amount, this.currencyDecimals) * numDays;
      } else if (limitDef.period === 'weekly') {
        if (!limitDef.start) {
          throw invalidTemplate(
            'Weekly limit requires a start date (YYYY-MM-DD)',
          );
        }
        const nextMonthValue = nextMonth(this.month);
        let week = limitDef.start;
        const baseLimit = roundToInt(limitDef.amount, this.currencyDecimals);
        while (week < nextMonthValue) {
          if (week >= this.month) this.limitAmount += baseLimit;
          week = addWeeks(week, 1);
        }
      } else if (limitDef.period === 'monthly') {
        this.limitAmount = roundToInt(limitDef.amount, this.currencyDecimals);
      } else {
        throw invalidTemplate('Invalid limit period. Check template syntax');
      }
      this.limitCheck = true;
      this.limitHold = Boolean(limitDef.hold);
      if (this.fromLastMonth >= this.limitAmount) {
        this.limitMet = true;
        if (this.limitHold) {
          this.limitExcess = 0;
          this.toBudgetAmount = 0;
          this.fullAmount = 0;
        } else {
          this.limitExcess = this.fromLastMonth - this.limitAmount;
          this.toBudgetAmount = -this.limitExcess;
          this.fullAmount = -this.limitExcess;
        }
      }
    }
  }

  private checkSpend() {
    if (this.templates.filter(t => t.type === 'spend').length > 1) {
      throw invalidTemplate('Only one spend template is allowed per category');
    }
  }

  private checkGoal() {
    if (this.goals.length > 1) {
      throw invalidTemplate('Only one #goal is allowed per category');
    }
  }

  private removeFraction(amount: number) {
    return roundToInt(
      Math.round(amount / 10 ** this.currencyDecimals),
      this.currencyDecimals,
    );
  }

  private getAverageStartMonth() {
    const previous = prevMonth(this.month);
    if (previous >= this.state.currentMonth) {
      return prevMonth(this.state.currentMonth);
    }
    return previous;
  }

  private getCategoryAverage(maxMonths: number) {
    const firstMonth = this.getAverageStartMonth();
    const firstActivityMonth = this.state.getFirstActivityMonth(
      this.category.id,
      firstMonth,
    );
    const months: string[] = [];
    let previous = firstMonth;
    for (let index = 0; index < maxMonths; index++) {
      if (firstActivityMonth !== null && previous < firstActivityMonth) break;
      months.push(previous);
      previous = prevMonth(previous);
    }
    if (months.length === 0) return 0;
    let total = 0;
    for (const month of months) {
      total += this.state.getSheetValue(
        month,
        `sum-amount-${this.category.id}`,
      );
    }
    return Math.round(total / months.length);
  }

  private runSimple(template: Extract<FundingTemplate, { type: 'simple' }>) {
    if (template.monthly != null) {
      return roundToInt(template.monthly, this.currencyDecimals);
    }
    return this.limitAmount - this.fromLastMonth;
  }

  private runRefill() {
    return this.limitAmount - this.fromLastMonth;
  }

  private runCopy(template: Extract<FundingTemplate, { type: 'copy' }>) {
    return this.state.getSheetValue(
      subMonths(this.month, template.lookBack),
      `budget-${this.category.id}`,
    );
  }

  private runPeriodic(
    template: Extract<FundingTemplate, { type: 'periodic' }>,
  ) {
    let toBudget = 0;
    const amount = roundToInt(template.amount, this.currencyDecimals);
    let date =
      template.starting && template.starting.length > 0
        ? template.starting
        : monthStartDay(this.month);
    const { period } = template.period;
    const numPeriods = template.period.amount;
    const shift = (value: string, count: number) => {
      switch (period) {
        case 'day':
          return addDays(value, count);
        case 'week':
          return addWeeks(value, count);
        case 'month':
          return addMonthsToDay(value, count);
        case 'year':
          return addMonthsToDay(value, count * 12);
        default:
          throw invalidTemplate(
            `Unrecognized periodic period: ${String(period)}`,
          );
      }
    };
    while (this.month > date) {
      date = shift(date, numPeriods);
    }
    if (differenceInCalendarMonths(this.month, date) < 0) return 0;
    const end = nextMonth(this.month);
    while (date < end) {
      toBudget += amount;
      date = shift(date, numPeriods);
    }
    return toBudget;
  }

  private runSpend(template: Extract<FundingTemplate, { type: 'spend' }>) {
    let fromMonth = template.from;
    let toMonth = template.month;
    let alreadyBudgeted = this.fromLastMonth;
    let firstMonth = true;
    const repeat = template.annual
      ? (template.repeat || 1) * 12
      : template.repeat;
    let months = differenceInCalendarMonths(toMonth, this.month);
    if (repeat && months < 0) {
      while (months < 0) {
        toMonth = addMonths(toMonth, repeat);
        fromMonth = addMonths(fromMonth, repeat);
        months = differenceInCalendarMonths(toMonth, this.month);
      }
    }
    for (
      let month = fromMonth;
      differenceInCalendarMonths(this.month, month) > 0;
      month = addMonths(month, 1)
    ) {
      if (firstMonth) {
        const spent = this.state.getSheetValue(
          month,
          `sum-amount-${this.category.id}`,
        );
        const balance = this.state.getSheetValue(
          month,
          `leftover-${this.category.id}`,
        );
        alreadyBudgeted = balance - spent;
        firstMonth = false;
      } else {
        alreadyBudgeted += this.state.getSheetValue(
          month,
          `budget-${this.category.id}`,
        );
      }
    }
    const numMonths = differenceInCalendarMonths(toMonth, this.month);
    const target = roundToInt(template.amount, this.currencyDecimals);
    if (numMonths < 0) return 0;
    return Math.round((target - alreadyBudgeted) / (numMonths + 1));
  }

  private runPercentage(
    template: Extract<FundingTemplate, { type: 'percentage' }>,
    availableFunds: number,
  ) {
    const percent = template.percent;
    const source = template.category;
    const lowered = source.toLowerCase();
    const sheet = template.previous ? prevMonth(this.month) : this.month;
    let monthlyIncome: number;
    if (lowered === 'all income') {
      monthlyIncome = this.state.getSheetValue(sheet, 'total-income');
    } else if (lowered === 'available funds') {
      monthlyIncome = availableFunds;
    } else {
      const incomeCategory = this.state.categories.find(
        category =>
          category.income &&
          (category.id === source || category.name.toLowerCase() === lowered),
      );
      if (!incomeCategory) {
        throw invalidTemplate(
          `Income category "${source}" not found for percentage template`,
        );
      }
      monthlyIncome = this.state.getSheetValue(
        sheet,
        `sum-amount-${incomeCategory.id}`,
      );
    }
    return Math.max(0, Math.round(monthlyIncome * (percent / 100)));
  }

  private averageForTemplate(
    template: Extract<FundingTemplate, { type: 'average' }>,
  ) {
    let average = this.getCategoryAverage(template.numMonths);
    if (average < 0) average *= -1;
    if (template.adjustment !== undefined && template.adjustmentType) {
      if (template.adjustmentType === 'percent') {
        average = (1 + template.adjustment / 100) * average;
      } else {
        average += roundToInt(template.adjustment, this.currencyDecimals);
      }
    }
    return Math.round(average);
  }

  private runBy() {
    const byTemplates = this.templates.filter(
      (template): template is Extract<FundingTemplate, { type: 'by' }> =>
        template.type === 'by',
    );
    const saved: Array<{ numMonths: number; period: number | undefined }> = [];
    let totalNeeded = 0;
    let shortest: number | undefined;
    for (const template of byTemplates) {
      let targetMonth = template.month;
      const period = template.annual
        ? (template.repeat || 1) * 12
        : template.repeat != null
          ? template.repeat
          : undefined;
      let numMonths = differenceInCalendarMonths(targetMonth, this.month);
      while (numMonths < 0 && period) {
        targetMonth = addMonths(targetMonth, period);
        numMonths = differenceInCalendarMonths(targetMonth, this.month);
      }
      saved.push({ numMonths, period });
      if (shortest === undefined || numMonths < shortest) shortest = numMonths;
    }
    const shortNumMonths = shortest || 0;
    const perTemplateNeed = new Map<
      Extract<FundingTemplate, { type: 'by' }>,
      number
    >();
    for (let index = 0; index < byTemplates.length; index++) {
      const template = byTemplates[index];
      const { numMonths, period } = saved[index];
      let amount: number;
      if (numMonths > shortNumMonths && period) {
        amount = Math.round(
          (roundToInt(template.amount, this.currencyDecimals) / period) *
            (period - numMonths + shortNumMonths),
        );
      } else if (numMonths > shortNumMonths) {
        amount = Math.round(
          (roundToInt(template.amount, this.currencyDecimals) /
            (numMonths + 1)) *
            (shortNumMonths + 1),
        );
      } else {
        amount = roundToInt(template.amount, this.currencyDecimals);
      }
      perTemplateNeed.set(template, amount);
      totalNeeded += amount;
    }
    const toBudget = Math.round(
      (totalNeeded - this.fromLastMonth) / (shortNumMonths + 1),
    );
    return { toBudget, perTemplateNeed };
  }

  isGoalOnly() {
    return (
      this.templates.length === 0 &&
      this.remainder.length === 0 &&
      this.goals.length > 0
    );
  }

  getPriorities() {
    return Array.from(this.priorities);
  }

  hasRemainder() {
    return this.remainderWeight > 0 && !this.limitMet;
  }

  getRemainderWeight() {
    return this.remainderWeight;
  }

  getLimitExcess() {
    return this.limitExcess;
  }

  runTemplatesForPriority(
    priority: number,
    budgetAvail: number,
    availStart: number,
  ): number {
    if (!this.priorities.has(priority)) return 0;
    if (this.limitMet) return 0;
    const selected = this.templates.filter(
      token => token.directive === 'template' && token.priority === priority,
    );
    let available = budgetAvail || 0;
    let toBudget = 0;
    const perTemplateLocal = new Map<FundingTemplate, number>();
    let byFlag = false;
    let remainder = 0;
    let scheduleFlag = false;
    let schedulePerTemplate: Map<FundingTemplate, number> | null = null;
    let byPerTemplate: Map<FundingTemplate, number> | null = null;
    for (const template of selected) {
      let newBudget = 0;
      switch (template.type) {
        case 'simple':
          newBudget = this.runSimple(template);
          break;
        case 'refill':
          newBudget = this.runRefill();
          break;
        case 'copy':
          newBudget = this.runCopy(template);
          break;
        case 'periodic':
          newBudget = this.runPeriodic(template);
          break;
        case 'spend':
          newBudget = this.runSpend(template);
          break;
        case 'percentage':
          newBudget = this.runPercentage(template, availStart);
          break;
        case 'by': {
          if (!byFlag) {
            const result = this.runBy();
            newBudget = result.toBudget;
            byPerTemplate = result.perTemplateNeed;
          } else {
            newBudget = 0;
          }
          byFlag = true;
          break;
        }
        case 'schedule': {
          if (!scheduleFlag) {
            const budgeted = this.fromLastMonth + toBudget;
            const result = runSchedule(
              selected,
              this.month,
              budgeted,
              remainder,
              this.fromLastMonth,
              toBudget,
              this.state,
              this.category,
            );
            newBudget = result.to_budget - toBudget;
            remainder = result.remainder;
            schedulePerTemplate = result.perScheduleMonthly;
            scheduleFlag = true;
          }
          break;
        }
        case 'average':
          newBudget = this.averageForTemplate(template);
          break;
        default:
          break;
      }
      available -= newBudget;
      toBudget += newBudget;
      perTemplateLocal.set(
        template,
        (perTemplateLocal.get(template) ?? 0) + newBudget,
      );
    }
    redistributeBatch(perTemplateLocal, selected, 'by', template => {
      if (template.type !== 'by') return 0;
      return Math.max(0, byPerTemplate?.get(template) ?? 0);
    });
    redistributeBatch(perTemplateLocal, selected, 'schedule', template => {
      if (template.type !== 'schedule') return 0;
      return Math.max(0, schedulePerTemplate?.get(template) ?? 0);
    });
    let scale = 1;
    if (this.limitCheck) {
      if (
        toBudget + this.toBudgetAmount + this.fromLastMonth >=
        this.limitAmount
      ) {
        const original = toBudget;
        toBudget = this.limitAmount - this.toBudgetAmount - this.fromLastMonth;
        this.limitMet = true;
        available = available + original - toBudget;
        if (original > 0) scale *= toBudget / original;
      }
    }
    if (this.hideDecimal) {
      const preRound = toBudget;
      toBudget = this.removeFraction(toBudget);
      if (preRound !== 0) scale *= toBudget / preRound;
    }
    if (
      priority > 0 &&
      available < 0 &&
      !this.category.income &&
      !this.skipAvailableClamp
    ) {
      this.fullAmount = (this.fullAmount || 0) + toBudget;
      const adjusted = Math.max(0, toBudget + available);
      if (toBudget > 0) scale *= adjusted / toBudget;
      toBudget = adjusted;
      this.toBudgetAmount += toBudget;
    } else {
      this.fullAmount = (this.fullAmount || 0) + toBudget;
      this.toBudgetAmount += toBudget;
    }
    const perRowScale = Math.max(0, scale);
    const items = Array.from(perTemplateLocal);
    let remaining = Math.max(0, toBudget);
    items.forEach(([template, value], index) => {
      const isLast = index === items.length - 1;
      const share = isLast
        ? remaining
        : Math.max(0, Math.min(remaining, Math.round(value * perRowScale)));
      const existing = this.perTemplateContribution.get(template) ?? 0;
      this.perTemplateContribution.set(template, existing + share);
      remaining -= share;
    });
    return this.category.income ? -toBudget : toBudget;
  }

  runRemainder(budgetAvail: number, perWeight: number) {
    if (this.remainder.length === 0) return 0;
    let toBudget = Math.round(this.remainderWeight * perWeight);
    let smallest = 1;
    if (this.hideDecimal) {
      toBudget = this.removeFraction(toBudget);
      smallest = 100;
    }
    if (toBudget > budgetAvail || budgetAvail - toBudget <= smallest) {
      toBudget = budgetAvail;
    }
    if (this.limitCheck) {
      if (
        toBudget + this.toBudgetAmount + this.fromLastMonth >=
        this.limitAmount
      ) {
        toBudget = this.limitAmount - this.toBudgetAmount - this.fromLastMonth;
        this.limitMet = true;
      }
    }
    if (toBudget > 0 && this.remainderWeight > 0) {
      let remaining = toBudget;
      for (let index = 0; index < this.remainder.length; index++) {
        const template = this.remainder[index];
        const isLast = index === this.remainder.length - 1;
        const weight = template.type === 'remainder' ? template.weight : 1;
        const share = isLast
          ? remaining
          : Math.round(toBudget * (weight / this.remainderWeight));
        const allocated = Math.max(0, Math.min(share, remaining));
        const existing = this.perTemplateContribution.get(template) ?? 0;
        this.perTemplateContribution.set(template, existing + allocated);
        remaining -= allocated;
      }
    }
    this.toBudgetAmount += toBudget;
    return toBudget;
  }

  getValues() {
    this.runGoal();
    return {
      budgeted: this.toBudgetAmount,
      goal: this.goalAmount,
      longGoal: this.isLongGoal,
      perTemplateContribution: this.perTemplateContribution,
    };
  }
}

function extractScheduleConditions(conditions: unknown[]) {
  const parsed = conditions.filter(
    (condition): condition is ScheduleCondition =>
      Boolean(condition) &&
      typeof condition === 'object' &&
      !Array.isArray(condition),
  );
  return {
    payee:
      parsed.find(
        condition => condition.op === 'is' && condition.field === 'payee',
      ) ||
      parsed.find(
        condition => condition.op === 'is' && condition.field === 'description',
      ) ||
      null,
    account:
      parsed.find(
        condition => condition.op === 'is' && condition.field === 'account',
      ) ||
      parsed.find(
        condition => condition.op === 'is' && condition.field === 'acct',
      ) ||
      null,
    amount:
      parsed.find(
        condition =>
          (condition.op === 'is' ||
            condition.op === 'isapprox' ||
            condition.op === 'isbetween') &&
          condition.field === 'amount',
      ) || null,
    date:
      parsed.find(
        condition =>
          (condition.op === 'is' || condition.op === 'isapprox') &&
          condition.field === 'date',
      ) || null,
  };
}

function nextScheduleDay(
  value: unknown,
  onOrAfter: string,
  skipWeekend = true,
): string | null {
  if (typeof value === 'string') {
    try {
      return parseDay(value) ? value : null;
    } catch {
      return null;
    }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const config = value as {
    frequency?: unknown;
    start?: unknown;
    interval?: unknown;
    skipWeekend?: unknown;
    weekendSolveMode?: unknown;
    patterns?: unknown;
    endMode?: unknown;
    endDate?: unknown;
    endOccurrences?: unknown;
  };
  if (
    !['daily', 'weekly', 'monthly', 'yearly'].includes(
      String(config.frequency),
    ) ||
    typeof config.start !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/.test(config.start) ||
    (config.interval != null &&
      (!Number.isSafeInteger(config.interval) ||
        Number(config.interval) < 1 ||
        Number(config.interval) > 1000)) ||
    (config.endMode === 'on_date' &&
      (typeof config.endDate !== 'string' ||
        !/^\d{4}-\d{2}-\d{2}$/.test(config.endDate))) ||
    (config.endMode === 'after_n_occurrences' &&
      (!Number.isSafeInteger(config.endOccurrences) ||
        Number(config.endOccurrences) < 1 ||
        Number(config.endOccurrences) > 10000))
  ) {
    return null;
  }
  if (
    config.patterns != null &&
    (!Array.isArray(config.patterns) ||
      config.patterns.some(
        pattern =>
          !pattern ||
          typeof pattern !== 'object' ||
          !['day', 'SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'].includes(
            String((pattern as { type?: unknown }).type),
          ) ||
          !Number.isInteger((pattern as { value?: unknown }).value) ||
          (pattern as { value?: unknown }).value === 0,
      ))
  ) {
    return null;
  }
  const target = parseDay(onOrAfter);
  if (skipWeekend && config.skipWeekend) {
    target.setUTCDate(target.getUTCDate() - 2);
  }
  try {
    const recurrence = new RSchedule({
      rrules: recurConfigToRSchedule(config as never),
    });
    for (const occurrence of recurrence
      .occurrences({ start: target, take: 7 })
      .toArray()) {
      const date = new Date(occurrence.date);
      if (skipWeekend && config.skipWeekend) {
        const weekday = date.getUTCDay();
        if (weekday === 0 || weekday === 6) {
          const mode =
            config.weekendSolveMode === 'before' ? 'before' : 'after';
          date.setUTCDate(
            date.getUTCDate() +
              (mode === 'before'
                ? weekday === 6
                  ? -1
                  : -2
                : weekday === 6
                  ? 2
                  : 1),
          );
        }
      }
      const day = dayFromDate(date);
      if (day >= onOrAfter && day <= '9999-12-31') return day;
    }
  } catch {
    return null;
  }
  return null;
}

function scheduleSkipWeekend(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const config = value as {
    skipWeekend?: unknown;
    weekendSolveMode?: unknown;
  };
  return config.skipWeekend === true ? config.weekendSolveMode : null;
}

function skippedWeekend(day: string, mode: unknown) {
  const date = parseDay(day);
  const weekday = date.getUTCDay();
  if (weekday !== 0 && weekday !== 6) return day;
  const before = mode === 'before';
  date.setUTCDate(
    date.getUTCDate() +
      (before ? (weekday === 6 ? -1 : -2) : weekday === 6 ? 2 : 1),
  );
  return dayFromDate(date);
}

function scheduleAmountCondition(
  conditions: unknown[],
): { amount: number; interval: number; frequency: string | undefined } | null {
  const { amount, date } = extractScheduleConditions(conditions);
  if (!amount || !date) return null;
  const dateValue = date.value;
  const frequency =
    dateValue &&
    typeof dateValue === 'object' &&
    !Array.isArray(dateValue) &&
    'frequency' in dateValue &&
    typeof (dateValue as { frequency?: unknown }).frequency === 'string'
      ? (dateValue as { frequency: string }).frequency
      : undefined;
  const intervalValue =
    dateValue &&
    typeof dateValue === 'object' &&
    !Array.isArray(dateValue) &&
    'interval' in dateValue
      ? Number((dateValue as { interval?: unknown }).interval)
      : 1;
  const interval =
    Number.isFinite(intervalValue) && intervalValue > 0 ? intervalValue : 1;
  const value = amount.value;
  if (amount.op === 'isbetween') {
    if (
      !value ||
      typeof value !== 'object' ||
      !Number.isFinite(Number((value as { num1?: unknown }).num1)) ||
      !Number.isFinite(Number((value as { num2?: unknown }).num2))
    ) {
      return null;
    }
    return {
      amount:
        Math.round(
          Number((value as { num1: number }).num1) +
            Number((value as { num2: number }).num2),
        ) / 2,
      interval,
      frequency,
    };
  }
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return { amount: value, interval, frequency };
}

function splitActionsForCategory(
  actions: unknown[],
  categoryId: string,
): number | null {
  if (
    !actions.some(action => {
      if (!action || typeof action !== 'object') return false;
      const options = (action as { options?: unknown }).options;
      return options && typeof options === 'object' && 'splitIndex' in options;
    })
  ) {
    return null;
  }
  const splits = new Map<
    number,
    { amount?: number; category?: string | null }
  >();
  for (const action of actions) {
    if (!action || typeof action !== 'object' || Array.isArray(action)) {
      continue;
    }
    const record = action as Record<string, unknown>;
    if (record.op === 'link-schedule') continue;
    const options = record.options;
    const index =
      options && typeof options === 'object' && !Array.isArray(options)
        ? Number((options as Record<string, unknown>).splitIndex)
        : NaN;
    if (!Number.isInteger(index) || index < 1 || index > 50) continue;
    const split = splits.get(index) ?? {};
    if (
      record.op === 'set-split-amount' &&
      options &&
      typeof options === 'object' &&
      (options as Record<string, unknown>).method === 'fixed-amount' &&
      typeof record.value === 'number' &&
      Number.isSafeInteger(record.value)
    ) {
      split.amount = record.value;
    } else if (
      record.op === 'set' &&
      record.field === 'category' &&
      (record.value === null || typeof record.value === 'string')
    ) {
      split.category = typeof record.value === 'string' ? record.value : null;
    } else if (
      (record.op === 'set-split-amount' ||
        (record.op === 'set' &&
          (record.field === 'category' || record.field === 'notes'))) &&
      record.op === 'set-split-amount' &&
      typeof (options as Record<string, unknown> | undefined)?.method ===
        'string' &&
      (options as Record<string, unknown>).method !== 'fixed-amount'
    ) {
      return null;
    }
    splits.set(index, split);
  }
  if (splits.size === 0) return null;
  let matched = 0;
  let found = false;
  for (const split of splits.values()) {
    if (split.amount === undefined) return null;
    if (split.category === categoryId) {
      matched += split.amount;
      found = true;
    }
  }
  return found ? matched : null;
}

function runSchedule(
  templates: FundingTemplate[],
  currentMonth: string,
  balance: number,
  initialRemainder: number,
  lastMonthBalance: number,
  initialToBudget: number,
  state: BudgetTemplateState,
  category: StateCategory,
) {
  const scheduleTemplates = templates.filter(
    (template): template is Extract<FundingTemplate, { type: 'schedule' }> =>
      template.type === 'schedule',
  );
  const targets: ScheduleTarget[] = [];
  const errors: string[] = [];

  for (const template of scheduleTemplates) {
    const schedule = state.schedules.find(candidate =>
      template.scheduleId
        ? candidate.id === template.scheduleId
        : candidate.name?.trim() === template.name?.trim(),
    );
    if (!schedule) {
      errors.push(
        `Schedule ${template.name ?? template.scheduleId ?? ''} does not exist`,
      );
      continue;
    }
    if (schedule.ruleError) {
      errors.push(schedule.ruleError);
      continue;
    }
    const {
      amount: baseAmount,
      interval,
      frequency,
    } = (() => {
      const result = scheduleAmountCondition(schedule.conditions);
      return result ?? { amount: NaN, interval: 1, frequency: undefined };
    })();
    if (!Number.isFinite(baseAmount)) {
      errors.push(`Schedule ${schedule.name ?? schedule.id} is invalid.`);
      continue;
    }
    const { date: dateCondition } = extractScheduleConditions(
      schedule.conditions,
    );
    if (!dateCondition) {
      errors.push(`Schedule ${schedule.name ?? schedule.id} has no date.`);
      continue;
    }
    let scheduleAmount = baseAmount;
    if (template.adjustment !== undefined && template.adjustmentType) {
      if (template.adjustmentType === 'percent') {
        scheduleAmount *= 1 + template.adjustment / 100;
      } else {
        const sign = scheduleAmount < 0 ? -1 : 1;
        scheduleAmount +=
          sign * roundToInt(template.adjustment, state.currencyDecimals);
      }
    }
    scheduleAmount = Math.round(scheduleAmount);
    const nextDate = nextScheduleDay(
      dateCondition.value,
      monthStartDay(currentMonth),
      true,
    );
    if (!nextDate) {
      errors.push(`Schedule ${schedule.name ?? schedule.id} is in the Past.`);
      continue;
    }
    let postRuleAmount = scheduleAmount;
    for (const action of schedule.actions) {
      if (!action || typeof action !== 'object' || Array.isArray(action)) {
        continue;
      }
      const record = action as Record<string, unknown>;
      if (
        record.op === 'set' &&
        record.field === 'amount' &&
        typeof record.value === 'number'
      ) {
        postRuleAmount = record.value;
      }
    }
    const categorySubtotal = splitActionsForCategory(
      schedule.actions,
      category.id,
    );
    const sign = category.income ? 1 : -1;
    const target = sign * (categorySubtotal ?? postRuleAmount);
    const numberMonths = differenceInCalendarMonths(nextDate, currentMonth);
    const displayName = schedule.name ?? template.name ?? '';
    if (numberMonths < 0) {
      errors.push(`Schedule ${displayName} is in the Past.`);
      continue;
    }
    if (schedule.completed) {
      errors.push(
        `Schedule ${displayName} is not active during the month in question.`,
      );
      continue;
    }
    const entry: ScheduleTarget = {
      template,
      target,
      next_date_string: nextDate,
      target_interval: interval,
      target_frequency: frequency,
      num_months: numberMonths,
      completed: schedule.completed,
      full: template.full ?? false,
      repeat: frequency !== undefined,
      name: displayName,
    };
    if (frequency !== undefined) {
      let monthlyTarget = 0;
      const periodEnd = addMonths(currentMonth, numberMonths + 1);
      const weekendSolve = scheduleSkipWeekend(dateCondition.value);
      let nextBaseDate = nextScheduleDay(
        dateCondition.value,
        monthStartDay(currentMonth),
        false,
      );
      if (nextBaseDate) {
        let nextDateCursor =
          weekendSolve !== null
            ? skippedWeekend(nextBaseDate, weekendSolve)
            : nextBaseDate;
        while (nextDateCursor < periodEnd) {
          monthlyTarget += -target;
          const currentDate = nextBaseDate;
          const oneDayLater = addDays(nextBaseDate, 1);
          nextBaseDate = nextScheduleDay(
            dateCondition.value,
            oneDayLater,
            false,
          );
          if (!nextBaseDate) break;
          nextDateCursor =
            weekendSolve !== null
              ? skippedWeekend(nextBaseDate, weekendSolve)
              : nextBaseDate;
          if (!differenceInCalendarDays(nextBaseDate, currentDate)) break;
        }
      }
      entry.target = -monthlyTarget;
    }
    targets.push(entry);
  }

  const validTargets = targets.filter(target => !target.completed);
  const isTracking = state.mode === 'tracking';
  const isPayMonthOf = (target: ScheduleTarget) =>
    target.full ||
    ((target.target_frequency === 'monthly' || !target.target_frequency) &&
      target.target_interval === 1 &&
      target.num_months === 0) ||
    (target.target_frequency === 'weekly' && target.target_interval <= 4) ||
    (target.target_frequency === 'daily' && target.target_interval <= 31) ||
    isTracking;
  const isSubMonthly = (target: ScheduleTarget) =>
    target.target_frequency === 'weekly' || target.target_frequency === 'daily';
  const payMonthOf = validTargets.filter(isPayMonthOf);
  const sinking = validTargets
    .filter(target => !isPayMonthOf(target))
    .sort((a, b) => a.next_date_string.localeCompare(b.next_date_string));
  const numSubMonthly = validTargets.filter(isSubMonthly).length;
  const totalPayMonthOf = payMonthOf.reduce(
    (total, target) => total + target.target,
    0,
  );
  const totalSinking = sinking.reduce(
    (total, target) => total + target.target,
    0,
  );
  const sinkingBase = sinking.reduce(
    (total, target) => total + monthlyBaseContribution(target),
    0,
  );
  const lastMonthGoal = state.getSheetValue(
    prevMonth(currentMonth),
    `goal-${category.id}`,
  );
  const perScheduleMonthly = new Map<FundingTemplate, number>();
  const addContribution = (template: FundingTemplate, amount: number) => {
    perScheduleMonthly.set(
      template,
      (perScheduleMonthly.get(template) ?? 0) + amount,
    );
  };
  let toBudget = initialToBudget;
  const remainder = initialRemainder;
  if (
    balance >= totalSinking + totalPayMonthOf ||
    (lastMonthGoal < totalSinking + totalPayMonthOf &&
      lastMonthGoal !== 0 &&
      balance >= lastMonthGoal &&
      numSubMonthly > 0)
  ) {
    toBudget += Math.round(totalPayMonthOf + sinkingBase);
    for (const target of payMonthOf) {
      if (target.num_months === 0) {
        addContribution(target.template, target.target);
      }
    }
    for (const target of sinking) {
      addContribution(target.template, monthlyBaseContribution(target));
    }
  } else {
    const { total, perSchedule } = sinkingBreakdown(
      sinking,
      remainder,
      lastMonthBalance,
    );
    if (sinking.length === 0) {
      toBudget += Math.round(totalPayMonthOf + total) - lastMonthBalance;
    } else {
      toBudget += Math.round(totalPayMonthOf + total);
    }
    for (const target of payMonthOf) {
      if (target.num_months === 0) {
        addContribution(target.template, target.target);
      }
    }
    for (const [template, amount] of perSchedule) {
      addContribution(template, amount);
    }
  }
  return { to_budget: toBudget, errors, remainder, perScheduleMonthly };
}

function sinkingBreakdown(
  targets: ScheduleTarget[],
  initialRemainder: number,
  lastMonthBalance: number,
) {
  let remainder = initialRemainder;
  let total = 0;
  const perSchedule = new Map<FundingTemplate, number>();
  targets.forEach((target, index) => {
    const needed =
      index === 0
        ? target.target - lastMonthBalance
        : target.target - remainder;
    let contribution = 0;
    if (needed >= 0) {
      contribution = needed;
      remainder = 0;
    } else {
      contribution = 0;
      remainder = Math.abs(needed);
    }
    const amount = contribution / (target.num_months + 1);
    total += amount;
    perSchedule.set(
      target.template,
      (perSchedule.get(target.template) ?? 0) + amount,
    );
  });
  return { total, perSchedule };
}

function monthlyBaseContribution(target: ScheduleTarget) {
  switch (target.target_frequency) {
    case 'yearly':
      return target.target / target.target_interval / 12;
    case 'monthly':
      return target.target / target.target_interval;
    case 'weekly':
    case 'daily': {
      const previous = subDays(
        target.next_date_string,
        target.target_frequency === 'weekly'
          ? target.target_interval * 7
          : target.target_interval,
      );
      let intervalMonths = differenceInCalendarMonths(
        target.next_date_string,
        previous,
      );
      if (intervalMonths === 0) intervalMonths = 1;
      return target.target / intervalMonths;
    }
    default:
      return target.target / target.target_interval;
  }
}

export function applyFundingTemplates(
  db: D1Database,
  options: {
    month: string;
    force?: boolean;
    categoryIds?: readonly string[];
    today?: Date;
  },
) {
  return applyFundingTemplatesInternal(db, options);
}

async function applyFundingTemplatesInternal(
  db: D1Database,
  options: {
    month: string;
    force?: boolean;
    categoryIds?: readonly string[];
    today?: Date;
  },
): Promise<TemplateNotification | 'conflict'> {
  const state = await loadBudgetTemplateState(db, options.month, options.today);
  const categoryIds = options.categoryIds ? new Set(options.categoryIds) : null;
  const categories = categoryIds
    ? state.categories.filter(category => categoryIds.has(category.id))
    : state.categories.filter(
        category =>
          !category.groupHidden &&
          !category.hidden &&
          (state.mode === 'tracking' || !category.income),
      );
  const categoryTemplates = new Map<string, FundingTemplate[]>();
  for (const category of categories) {
    if (category.goalError) {
      return {
        sticky: true,
        message: 'template-errors',
        pre: `${category.name}: ${category.goalError}`,
      };
    }
    if (category.goalDef) categoryTemplates.set(category.id, category.goalDef);
  }
  const computed = computeTemplates(
    state,
    options.month,
    Boolean(options.force),
    categories,
    categoryTemplates,
  );
  if (computed.errors.length > 0) {
    return {
      sticky: true,
      message: 'template-errors',
      pre: computed.errors.join('\n\n'),
    };
  }
  if (computed.contexts.length === 0) {
    for (const goal of computed.orphanGoals) {
      state.setGoal(goal.category, options.month, null, null);
    }
    const flushed = await state.flush();
    if (flushed === 'conflict') return 'conflict';
    return { type: 'message', message: 'templates-up-to-date' };
  }
  const goalList = [...computed.orphanGoals];
  for (const context of computed.contexts) {
    const values = context.getValues();
    state.setBudget(context.category.id, options.month, values.budgeted);
    goalList.push({
      category: context.category.id,
      goal: values.goal,
      longGoal: values.longGoal ? 1 : null,
    });
  }
  for (const goal of goalList) {
    state.setGoal(goal.category, options.month, goal.goal, goal.longGoal);
  }
  const flushed = await state.flush();
  if (flushed === 'conflict') return 'conflict';
  return {
    type: 'message',
    message: 'templates-applied',
    count: computed.contexts.length,
  };
}

function computeTemplates(
  state: BudgetTemplateState,
  month: string,
  force: boolean,
  categories: StateCategory[],
  categoryTemplates: Map<string, FundingTemplate[]>,
  skipAvailableClamp = false,
) {
  const availableCell = state.mode === 'tracking' ? 'total-saved' : 'to-budget';
  let availBudget = state.getSheetValue(month, availableCell);
  const prioritiesSet = new Set<number>();
  const errors: string[] = [];
  const orphanGoals: Array<{
    category: string;
    goal: number | null;
    longGoal: number | null;
  }> = [];
  const contexts: TemplateContext[] = [];
  for (const category of categories) {
    const templates = categoryTemplates.get(category.id);
    const budgeted = state.getSheetValue(month, `budget-${category.id}`);
    const hasExistingGoal = state.hasGoalFields(month, category.id);
    if ((budgeted === 0 || force) && templates) {
      try {
        const context = TemplateContext.init(
          templates,
          category,
          month,
          state,
          budgeted,
          skipAvailableClamp,
        );
        if (!context.isGoalOnly()) availBudget += budgeted;
        availBudget += context.getLimitExcess();
        for (const priority of context.getPriorities()) {
          prioritiesSet.add(priority);
        }
        contexts.push(context);
      } catch (error) {
        errors.push(
          `${category.name}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    } else if (hasExistingGoal && !templates) {
      orphanGoals.push({ category: category.id, goal: null, longGoal: null });
    }
  }
  if (errors.length > 0) return { contexts, errors, orphanGoals };
  const priorities = [...prioritiesSet].sort((a, b) => a - b);
  for (const priority of priorities) {
    const availStart = availBudget;
    for (const context of contexts) {
      const budget = context.runTemplatesForPriority(
        priority,
        availBudget,
        availStart,
      );
      availBudget -= budget;
    }
  }
  distributeRemainder(contexts, availBudget);
  return { contexts, errors, orphanGoals };
}

export async function dryRunCategoryTemplate(
  db: D1Database,
  options: {
    month: string;
    categoryId: string;
    templates: FundingTemplate[];
    today?: Date;
  },
): Promise<DryRunCategoryResult> {
  const state = await loadBudgetTemplateState(db, options.month, options.today);
  const category = state.categoriesById.get(options.categoryId);
  if (!category) {
    return {
      budgeted: 0,
      perTemplate: options.templates.map(() => 0),
    };
  }
  const computed = computeTemplates(
    state,
    options.month,
    true,
    [category],
    new Map([[category.id, options.templates]]),
    true,
  );
  const context = computed.contexts.find(
    item => item.category.id === options.categoryId,
  );
  if (!context) {
    return {
      budgeted: 0,
      perTemplate: options.templates.map(() => 0),
    };
  }
  const values = context.getValues();
  return {
    budgeted: values.budgeted,
    perTemplate: options.templates.map(
      template => values.perTemplateContribution.get(template) ?? 0,
    ),
  };
}

export async function checkBudgetTemplates(
  db: D1Database,
  today = new Date(),
): Promise<TemplateNotification> {
  // Validate that every stored automation can be interpreted by the engine.
  const month = `${today.getUTCFullYear()}-${String(today.getUTCMonth() + 1).padStart(2, '0')}`;
  const state = await loadBudgetTemplateState(db, month, today);
  const errors: string[] = [];
  for (const category of state.categories) {
    if (category.goalError) {
      errors.push(`${category.name}: ${category.goalError}`);
      continue;
    }
    if (category.cleanupError) {
      errors.push(`${category.name}: ${category.cleanupError}`);
    }
    if (!category.goalDef) continue;
    try {
      TemplateContext.init(
        category.goalDef,
        category,
        state.month,
        state,
        state.getSheetValue(state.month, `budget-${category.id}`),
      );
    } catch (error) {
      errors.push(
        `${category.name}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  if (errors.length > 0) {
    return {
      sticky: true,
      message: 'template-errors',
      pre: errors.join('\n\n'),
    };
  }
  const checked = checkTemplateNotes();
  if (checked) return checked;
  return { type: 'message', message: 'templates-check-passed' };
}

export async function runCleanupRules(
  db: D1Database,
  options: { month: string; today?: Date },
): Promise<TemplateNotification | 'conflict'> {
  const state = await loadBudgetTemplateState(db, options.month, options.today);
  const month = options.month;
  const categories = state.categories;
  const errors: string[] = [];
  const warnings: string[] = [];
  let numSources = 0;
  let numSinks = 0;
  let totalWeight = 0;
  const sinkCategories: Array<{
    category: StateCategory;
    weight: number;
  }> = [];
  const groupSources: Array<{ category: string; groupId: string }> = [];
  const groupSinks: Array<{
    category: string;
    groupId: string;
    weight: number;
  }> = [];
  const groupOverspend: Array<{ category: string; groupId: string }> = [];

  for (const category of categories) {
    if (category.cleanupError) {
      errors.push(`${category.name}: ${category.cleanupError}`);
      continue;
    }
    if (!category.cleanupDef) continue;
    for (const rule of category.cleanupDef) {
      if (rule.role === 'source' && rule.groupId !== null) {
        groupSources.push({ category: category.id, groupId: rule.groupId });
      } else if (rule.role === 'sink' && rule.groupId !== null) {
        groupSinks.push({
          category: category.id,
          groupId: rule.groupId,
          weight: rule.weight,
        });
      } else if (rule.role === 'overspend') {
        groupOverspend.push({ category: category.id, groupId: rule.groupId });
      }
    }
  }
  const categoryNames = new Map(
    categories.map(category => [category.id, category.name]),
  );
  const groupNames = state.cleanupGroups;

  const groupWarnings = await applyGroupCleanups(
    state,
    month,
    groupSources,
    groupSinks,
    groupOverspend,
    groupNames,
    categoryNames,
  );
  warnings.splice(1, 0, ...groupWarnings);

  for (const category of categories) {
    if (category.cleanupError || !category.cleanupDef) continue;
    const globalSource = category.cleanupDef.find(
      rule => rule.role === 'source' && rule.groupId === null,
    );
    if (globalSource) {
      const balance = state.getSheetValue(month, `leftover-${category.id}`);
      const budgeted = state.getSheetValue(month, `budget-${category.id}`);
      if (balance >= 0) {
        state.setBudget(category.id, month, budgeted - balance);
        state.setGoal(category.id, month, budgeted - balance, 0);
        numSources += 1;
      } else {
        warnings.push(`${category.name} does not have available funds.`);
      }
    }
    const globalSink = category.cleanupDef.find(
      rule => rule.role === 'sink' && rule.groupId === null,
    );
    if (globalSink && globalSink.role === 'sink') {
      sinkCategories.push({
        category,
        weight: globalSink.weight,
      });
      numSinks += 1;
      totalWeight += globalSink.weight;
    }
  }

  for (const category of categories) {
    const budgetAvailable = state.getSheetValue(month, 'to-budget');
    const balance = state.getSheetValue(month, `leftover-${category.id}`);
    const budgeted = state.getSheetValue(month, `budget-${category.id}`);
    const toBudget = budgeted + Math.abs(balance);
    const carryover = state.getCarryover(month, category.id) ? 1 : 0;
    if (
      balance < 0 &&
      Math.abs(balance) <= budgetAvailable &&
      !category.income &&
      carryover === 0
    ) {
      state.setBudget(category.id, month, toBudget);
    } else if (
      balance < 0 &&
      !category.income &&
      carryover === 0 &&
      Math.abs(balance) > budgetAvailable
    ) {
      state.setBudget(category.id, month, budgeted + budgetAvailable);
    }
  }

  const budgetAvailable = state.getSheetValue(month, 'to-budget');
  if (budgetAvailable < 0) {
    warnings.push('Global: No funds are available to reallocate.');
  }
  for (let index = 0; index < sinkCategories.length; index++) {
    const { category, weight } = sinkCategories[index];
    const budgeted = state.getSheetValue(month, `budget-${category.id}`);
    let toBudget =
      budgeted + Math.round((weight / totalWeight) * budgetAvailable);
    if (index === sinkCategories.length - 1) {
      const currentBudgetAvailable = state.getSheetValue(month, 'to-budget');
      if (toBudget > currentBudgetAvailable) {
        toBudget = budgeted + currentBudgetAvailable;
      }
    }
    state.setBudget(category.id, month, toBudget);
  }

  const flushed = await state.flush();
  if (flushed === 'conflict') return 'conflict';

  if (numSources === 0) {
    if (errors.length) {
      return {
        type: 'error',
        sticky: true,
        message: 'template-errors',
        pre: errors.join('\n\n'),
      };
    }
    if (warnings.length) {
      return {
        type: 'warning',
        message: 'cleanup-no-funds',
        pre: warnings.join('\n\n'),
      };
    }
    return { type: 'message', message: 'cleanup-up-to-date' };
  }
  if (errors.length) {
    return {
      type: 'error',
      sticky: true,
      message: 'cleanup-applied-with-errors',
      sourceCount: numSources,
      sinkCount: numSinks,
      pre: errors.join('\n\n'),
    };
  }
  if (warnings.length) {
    return {
      type: 'warning',
      message: 'cleanup-no-funds',
      pre: warnings.join('\n\n'),
    };
  }
  if (budgetAvailable === 0) {
    return { type: 'message', message: 'cleanup-up-to-date' };
  }
  return {
    type: 'message',
    message: 'cleanup-applied',
    sourceCount: numSources,
    sinkCount: numSinks,
  };
}

async function applyGroupCleanups(
  state: BudgetTemplateState,
  month: string,
  initialSources: Array<{ category: string; groupId: string }>,
  sinks: Array<{ category: string; groupId: string; weight: number }>,
  overspend: Array<{ category: string; groupId: string }>,
  groupNamesById: Map<string, string>,
  categoryNamesById: Map<string, string>,
) {
  const warnings: string[] = [];
  let sourceGroups = initialSources;
  while (sourceGroups.length > 0) {
    const groupId = sourceGroups[0].groupId;
    const tempSources = sourceGroups.filter(group => group.groupId === groupId);
    const sinkGroup = sinks.filter(group => group.groupId === groupId);
    const overspendGroup = overspend.filter(group => group.groupId === groupId);
    let totalWeight = 0;
    let availableAmount = 0;
    if (sinkGroup.length > 0 || overspendGroup.length > 0) {
      for (const source of tempSources) {
        const balance = state.getSheetValue(
          month,
          `leftover-${source.category}`,
        );
        if (balance < 0) {
          const name =
            categoryNamesById.get(source.category) ?? source.category;
          warnings.push(`${name} does not have available funds.`);
          continue;
        }
        const budgeted = state.getSheetValue(
          month,
          `budget-${source.category}`,
        );
        state.setBudget(source.category, month, budgeted - balance);
        availableAmount += balance;
      }
      for (const sink of sinkGroup) totalWeight += sink.weight;
      for (
        let index = 0;
        index < overspendGroup.length && availableAmount > 0;
        index++
      ) {
        const item = overspendGroup[index];
        const balance = state.getSheetValue(month, `leftover-${item.category}`);
        const budgeted = state.getSheetValue(month, `budget-${item.category}`);
        const target = budgeted + Math.abs(balance);
        const carryover = state.getCarryover(month, item.category) ? 1 : 0;
        if (
          balance < 0 &&
          Math.abs(balance) <= availableAmount &&
          carryover === 0
        ) {
          state.setBudget(item.category, month, target);
          availableAmount -= Math.abs(balance);
        } else if (
          balance < 0 &&
          carryover === 0 &&
          Math.abs(balance) > availableAmount
        ) {
          state.setBudget(item.category, month, budgeted + availableAmount);
          availableAmount = 0;
        }
      }
      for (const sink of sinkGroup) {
        if (availableAmount <= 0) break;
        const budgeted = state.getSheetValue(month, `budget-${sink.category}`);
        const target =
          budgeted + Math.round((sink.weight / totalWeight) * availableAmount);
        state.setBudget(sink.category, month, target);
      }
    } else {
      const groupName = groupNamesById.get(groupId) ?? groupId;
      warnings.push(
        `Cleanup group "${groupName}" has no matching sink categories.`,
      );
    }
    sourceGroups = sourceGroups.filter(group => group.groupId !== groupId);
  }
  return warnings;
}
