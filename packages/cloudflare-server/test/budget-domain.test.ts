import { Effect, Schema } from 'effect';
import { describe, expect, it } from 'vitest';

import { parseAllocationEdit } from '../src/budget/budget-allocation';
import {
  budgetMoveAmount,
  maxBudgetAmount,
  projectMonth,
} from '../src/budget/budget-domain';
import {
  BudgetMonthStore,
  projectBudgetMonths,
} from '../src/budget/budget-month';
import { BudgetMonthSchema } from '../src/budget/budget-month-schema';
import { parseBudgetMove } from '../src/budget/budget-move';

const data = {
  mode: 'envelope',
  groups: [{ id: 'expenses', name: 'Expenses', income: 0, hidden: 0 }],
  categories: ['food', 'clothes'].map(id => ({
    id,
    name: id,
    groupId: 'expenses',
    income: 0,
    hidden: 0,
  })),
  allocations: [
    { month: 202601, category: 'food', amount: 1000, carryover: 1 },
    { month: 202601, category: 'clothes', amount: 800, carryover: 0 },
  ],
  activity: [{ month: 202601, category: 'food', amount: -1400 }],
  holds: [],
} as const;

const cover = { action: 'cover', from: 'clothes', to: 'food' } as const;

describe('budget month domain', () => {
  it('settles carried overspending through months with no records', () => {
    const february = projectMonth({ ...data, month: 202602 });
    expect(february.groups[0].categories[0].balance).toBe(-400);
    expect(february.summary.lastMonthOverspent).toBe(0);

    const march = projectMonth({ ...data, month: 202603 });
    expect(march.groups[0].categories[0].balance).toBe(0);
    expect(march.summary.lastMonthOverspent).toBe(-400);
    expect(
      projectMonth({ ...data, month: 202612 }).summary.lastMonthOverspent,
    ).toBe(0);
  });

  it('caps cover amounts at the deficit and declines unavailable moves', () => {
    const month = projectMonth({ ...data, month: 202601 });
    expect(budgetMoveAmount(cover, month)).toBe(400);
    expect(budgetMoveAmount({ ...cover, amount: 250 }, month)).toBe(250);
    expect(budgetMoveAmount({ ...cover, from: 'missing' }, month)).toBe(0);
    expect(budgetMoveAmount({ ...cover, from: 'to-budget' }, month)).toBe(0);
    expect(
      budgetMoveAmount(
        cover,
        projectMonth({ ...data, mode: 'tracking', month: 202601 }),
      ),
    ).toBe(0);
  });

  it('projects requested months in order using one snapshot and decodes the SPA payload', async () => {
    const months = [202603, 202601];
    const results = await Effect.runPromise(
      projectBudgetMonths(months).pipe(
        Effect.provideService(BudgetMonthStore, {
          load: requested => {
            expect(requested).toEqual(months);
            return Effect.succeed({
              ...data,
              revision: 3,
              notes: new Map([['budget-2026-01', 'January note']]),
            });
          },
        }),
      ),
    );
    expect(
      results.map(({ month, revision, note }) => ({ month, revision, note })),
    ).toEqual([
      { month: '2026-03', revision: 3, note: '' },
      { month: '2026-01', revision: 3, note: 'January note' },
    ]);
    const decode = Schema.decodeUnknownSync(BudgetMonthSchema);
    expect(decode(JSON.parse(JSON.stringify(results[1])))).toEqual(results[1]);
    expect(() => decode({ ...results[1], mode: 'tracking' })).toThrow();
  });
});

describe('budget command schemas', () => {
  it('accepts signed cents up to the allocation limit', () => {
    const edit = {
      month: '2026-01',
      category: 'food',
      amount: -maxBudgetAmount,
      mode: 'tracking',
    };
    expect(parseAllocationEdit(edit)).toEqual(edit);
    expect(
      parseAllocationEdit({ ...edit, amount: -maxBudgetAmount - 1 }),
    ).toBeNull();
    expect(parseAllocationEdit({ ...edit, month: '2026-00' })).toBeNull();
  });

  it('allows an omitted amount only for cover and normalizes explicit moves', () => {
    const move = { month: '2026-01', from: 'clothes', to: 'food' };
    expect(parseBudgetMove(move)).toBeNull();
    expect(parseBudgetMove({ ...move, action: 'move', amount: 10 })).toEqual({
      ...move,
      amount: 10,
    });
    expect(parseBudgetMove({ ...move, action: 'cover' })).toEqual({
      ...move,
      action: 'cover',
    });
    expect(parseBudgetMove({ ...move, action: 'cover', amount: 0 })).toBeNull();
    expect(parseBudgetMove({ ...move, to: move.from, amount: 10 })).toBeNull();
  });
});
