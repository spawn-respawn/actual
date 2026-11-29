import { beforeEach, expect, it } from 'vitest';

import * as db from '#server/db';
import * as sheet from '#server/sheet';

import { createBudget } from './base';

beforeEach(global.emptyDatabase());

it.each(['envelope', 'tracking'])(
  'calculates the D1 parity fixture in %s mode',
  async mode => {
    db.execQuery(`
    INSERT INTO category_groups (id, name, is_income) VALUES ('expenses', 'Expenses', 0), ('income', 'Income', 1);
    INSERT INTO categories (id, name, cat_group, is_income) VALUES ('food', 'Food', 'expenses', 0), ('clothes', 'Clothes', 'expenses', 0), ('pay', 'Pay', 'income', 1);
    INSERT INTO accounts (id, name, offbudget) VALUES ('bank', 'Bank', 0), ('invest', 'Investments', 1);
    INSERT INTO category_mapping (id, transferId) VALUES ('food', 'food'), ('clothes', 'clothes'), ('pay', 'pay');
    INSERT INTO zero_budgets (id, month, category, amount, carryover) VALUES ('food-dec', 202612, 'food', 1000, 1), ('clothes-dec', 202612, 'clothes', 500, 0), ('food-jan', 202701, 'food', 2500, 0);
    INSERT INTO zero_budget_months (id, buffered) VALUES ('2026-12', 200);
    INSERT INTO reflect_budgets (id, month, category, amount, carryover) VALUES ('food-dec', 202612, 'food', 1000, 1), ('clothes-dec', 202612, 'clothes', 2000, 0), ('food-jan', 202701, 'food', 2500, 0), ('pay-jan', 202701, 'pay', 5000, 0);
    INSERT INTO transactions (id, acct, date, category, amount, isParent, isChild, parent_id, tombstone) VALUES ('income', 'bank', 20261201, 'pay', 10000, 0, 0, NULL, 0), ('split', 'bank', 20261231, 'food', -3000, 1, 0, NULL, 0), ('food-leg', 'bank', 20261231, 'food', -2000, 0, 1, 'split', 0), ('clothes-leg', 'bank', 20261231, 'clothes', -1000, 0, 1, 'split', 0), ('dead-split', 'bank', 20270101, NULL, -700, 1, 0, NULL, 1), ('dead-leg', 'bank', 20270101, 'food', -700, 0, 1, 'dead-split', 0);
    INSERT INTO transactions (id, acct, date, category, amount, transferred_id) VALUES ('out', 'bank', 20270101, 'clothes', -300, 'in'), ('in', 'invest', 20270101, 'clothes', 300, 'out');
  `);
    db.runQuery('INSERT INTO preferences (id, value) VALUES (?, ?)', [
      'budgetType',
      mode,
    ]);
    const spreadsheet = await sheet.loadSpreadsheet(db);
    spreadsheet.setMeta({ budgetType: mode });
    await createBudget(['2026-12', '2027-01', '2027-02', '2027-03']);
    const cells = (month: string, names: string[]) =>
      names.map(name => sheet.getCellValue(`budget${month}`, name));

    expect(
      cells('202701', [
        'group-budget-expenses',
        'group-sum-amount-expenses',
        'group-leftover-expenses',
        'leftover-food',
        'leftover-clothes',
      ]),
    ).toEqual([2500, -300, 1200, 1500, -300]);
    if (mode === 'envelope') {
      expect(
        cells('202612', [
          'total-budgeted',
          'total-spent',
          'total-leftover',
          'available-funds',
          'buffered-selected',
          'to-budget',
        ]),
      ).toEqual([-1500, -3000, -1500, 10000, 200, 8300]);
      expect(
        cells('202701', [
          'available-funds',
          'last-month-overspent',
          'to-budget',
        ]),
      ).toEqual([8500, -500, 5500]);
      expect(
        cells('202703', [
          'total-leftover',
          'last-month-overspent',
          'to-budget',
        ]),
      ).toEqual([1500, 0, 5200]);
    } else {
      expect(
        cells('202701', ['total-budget-income', 'total-saved', 'real-saved']),
      ).toEqual([5000, 2500, -300]);
    }
  },
);
