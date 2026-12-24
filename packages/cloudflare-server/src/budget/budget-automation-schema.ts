import { Schema } from 'effect';

const Text = Schema.String.pipe(Schema.maxLength(4000));
export const AutomationId = Schema.String.pipe(
  Schema.minLength(1),
  Schema.maxLength(256),
  Schema.pattern(/\S/),
);
const Month = Schema.String.pipe(Schema.pattern(/^\d{4}-(0[1-9]|1[0-2])$/));
const Day = Schema.String.pipe(
  Schema.filter(day => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
    const date = new Date(`${day}T00:00:00Z`);
    return (
      Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === day
    );
  }),
);
const Amount = Schema.Finite.pipe(
  Schema.between(-Number.MAX_SAFE_INTEGER / 100, Number.MAX_SAFE_INTEGER / 100),
);
const Count = Schema.Int.pipe(Schema.between(1, 10000));
const Description = { description: Schema.optional(Text) };
const Rule = {
  ...Description,
  directive: Schema.Literal('template'),
  priority: Schema.NonNegativeInt,
};
const Unprioritized = { ...Rule, priority: Schema.Null };
const Limit = Schema.Struct({
  amount: Amount,
  hold: Schema.Boolean,
  period: Schema.Literal('daily', 'weekly', 'monthly'),
  start: Schema.optional(Day),
});
const Deadline = {
  amount: Amount,
  month: Month,
  annual: Schema.optional(Schema.Boolean),
  repeat: Schema.optional(Count),
};
const Adjustment = {
  adjustment: Schema.optional(Amount),
  adjustmentType: Schema.optional(Schema.Literal('percent', 'fixed')),
};

// Keep the shapes used by Actual's existing editor and SQLite export, but
// never persist parser errors as funding rules.
export const FundingTemplate = Schema.Union(
  Schema.Struct({
    ...Description,
    type: Schema.Literal('goal'),
    directive: Schema.Literal('goal'),
    amount: Amount,
  }),
  Schema.Struct({
    ...Rule,
    type: Schema.Literal('simple'),
    monthly: Schema.optional(Amount),
    limit: Schema.optional(Limit),
  }),
  Schema.Struct({
    ...Rule,
    type: Schema.Literal('periodic'),
    amount: Amount,
    period: Schema.Struct({
      period: Schema.Literal('day', 'week', 'month', 'year'),
      amount: Count,
    }),
    starting: Day,
    limit: Schema.optional(Limit),
  }),
  Schema.Struct({
    ...Rule,
    type: Schema.Literal('by'),
    ...Deadline,
    from: Schema.optional(Month),
  }),
  Schema.Struct({
    ...Rule,
    type: Schema.Literal('spend'),
    ...Deadline,
    from: Month,
  }),
  Schema.Struct({
    ...Rule,
    type: Schema.Literal('percentage'),
    percent: Amount,
    previous: Schema.Boolean,
    category: AutomationId,
  }),
  Schema.Struct({
    ...Rule,
    type: Schema.Literal('schedule'),
    name: Schema.optional(Text),
    scheduleId: Schema.optional(AutomationId),
    full: Schema.optional(Schema.Boolean),
    ...Adjustment,
  }),
  Schema.Struct({
    ...Rule,
    type: Schema.Literal('average'),
    numMonths: Count,
    ...Adjustment,
  }),
  Schema.Struct({
    ...Rule,
    type: Schema.Literal('copy'),
    lookBack: Count,
    limit: Schema.optional(Limit),
  }),
  Schema.Struct({ ...Rule, type: Schema.Literal('refill') }),
  Schema.Struct({
    ...Unprioritized,
    type: Schema.Literal('remainder'),
    weight: Schema.Finite.pipe(Schema.positive()),
    limit: Schema.optional(Limit),
  }),
  Schema.Struct({
    ...Unprioritized,
    type: Schema.Literal('limit'),
    ...Limit.fields,
  }),
).pipe(
  Schema.filter(template => {
    if (
      template.type === 'schedule' &&
      !template.scheduleId &&
      !template.name?.trim()
    ) {
      return false;
    }
    if (
      (template.type === 'schedule' || template.type === 'average') &&
      template.adjustmentType === 'percent' &&
      template.adjustment !== undefined
    ) {
      return template.adjustment > -100 && template.adjustment <= 1000;
    }
    return true;
  }),
);

export const CleanupRule = Schema.Union(
  Schema.Struct({
    role: Schema.Literal('source'),
    groupId: Schema.NullOr(AutomationId),
  }),
  Schema.Struct({
    role: Schema.Literal('sink'),
    groupId: Schema.NullOr(AutomationId),
    weight: Schema.Finite.pipe(Schema.positive()),
  }),
  Schema.Struct({ role: Schema.Literal('overspend'), groupId: AutomationId }),
);
export const FundingTemplates = Schema.Array(FundingTemplate).pipe(
  Schema.maxItems(100),
);
export const CleanupRules = Schema.Array(CleanupRule).pipe(
  Schema.maxItems(100),
);
export const CategoryAutomation = Schema.Struct({
  id: AutomationId,
  templates: FundingTemplates,
  cleanup: Schema.optional(CleanupRules),
});
export type CategoryAutomation = typeof CategoryAutomation.Type;
export type FundingTemplate = typeof FundingTemplate.Type;
export type CleanupRule = typeof CleanupRule.Type;
