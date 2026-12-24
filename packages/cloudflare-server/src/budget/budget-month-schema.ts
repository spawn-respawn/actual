import { Schema } from 'effect';

import {
  maxBudgetAmount,
  parseBudgetMonth,
} from '#server/budget/budget-domain';

const Month = Schema.String.pipe(
  Schema.filter(value => parseBudgetMonth(value) !== null),
);
const Mode = Schema.Literal('envelope', 'tracking');
const CategoryId = Schema.String.pipe(
  Schema.maxLength(256),
  Schema.filter(value => value.trim().length > 0),
);
const Amount = Schema.Int.pipe(
  Schema.between(-maxBudgetAmount, maxBudgetAmount),
);
const MoveAmount = Amount.pipe(Schema.positive());

export const AllocationEditSchema = Schema.Struct({
  month: Month,
  category: CategoryId,
  amount: Amount,
  mode: Mode,
});
export type AllocationEdit = typeof AllocationEditSchema.Type;

const moveFields = { month: Month, from: CategoryId, to: CategoryId };
export const BudgetMoveSchema = Schema.Union(
  Schema.Struct({
    ...moveFields,
    action: Schema.optional(Schema.Literal('move')),
    amount: MoveAmount,
  }),
  Schema.Struct({
    ...moveFields,
    action: Schema.Literal('cover'),
    amount: Schema.optional(MoveAmount),
  }),
).pipe(Schema.filter(({ from, to }) => from !== to));
export type BudgetMove = typeof BudgetMoveSchema.Type;

const amounts = {
  budgeted: Schema.Finite,
  balance: Schema.Finite,
  activity: Schema.Finite,
};
const categoryFields = {
  id: Schema.String,
  name: Schema.String,
  income: Schema.Number,
  hidden: Schema.Number,
};
export const BudgetMonthSchema = Schema.Struct({
  month: Month,
  mode: Mode,
  revision: Schema.NonNegativeInt,
  note: Schema.String,
  groups: Schema.Array(
    Schema.Struct({
      ...categoryFields,
      totals: Schema.Struct(amounts),
      categories: Schema.Array(
        Schema.Struct({
          ...categoryFields,
          ...amounts,
          groupId: Schema.String,
          carryover: Schema.Boolean,
        }),
      ),
    }),
  ),
  totals: Schema.Struct(amounts),
  summary: Schema.Union(
    Schema.Struct({
      income: Schema.Finite,
      available: Schema.Finite,
      lastMonthOverspent: Schema.Finite,
      held: Schema.Finite,
      buffered: Schema.Finite,
      toBudget: Schema.Finite,
      fromLastMonth: Schema.Finite,
    }),
    Schema.Struct({
      income: Schema.Finite,
      budgetedIncome: Schema.Finite,
      budgetedSavings: Schema.Finite,
      actualSavings: Schema.Finite,
    }),
  ),
}).pipe(
  Schema.filter(
    ({ mode, summary }) => (mode === 'envelope') === 'toBudget' in summary,
  ),
);
export type BudgetMonth = typeof BudgetMonthSchema.Type;
