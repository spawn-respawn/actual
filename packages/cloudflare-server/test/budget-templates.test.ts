// Miniflare supplies the Cloudflare virtual test module.
// oxlint-disable-next-line actual/no-extraneous-dependencies
import { applyD1Migrations, env } from 'cloudflare:test';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { readBudgetMonth } from '../src/budget/budget-month';
import {
  applyFundingTemplates,
  checkBudgetTemplates,
  dryRunCategoryTemplate,
  runCleanupRules,
} from '../src/budget/budget-templates';

const { DB, BUDGET_TEST_MIGRATIONS } = env as typeof env & {
  DB: D1Database;
  BUDGET_TEST_MIGRATIONS: Parameters<typeof applyD1Migrations>[1];
};

async function setupCategory(
  id: string,
  name: string,
  overrides: {
    goalDef?: unknown;
    cleanupDef?: unknown;
    income?: boolean;
  } = {},
) {
  await DB.prepare(
    `INSERT INTO budget_category_groups (id, name, is_income) VALUES ('expenses', 'Expenses', 0), ('income', 'Income', 1) ON CONFLICT(id) DO NOTHING`,
  ).run();
  await DB.prepare(
    `INSERT INTO budget_categories (id, name, category_group_id, is_income, goal_def, cleanup_def, template_settings)
     VALUES (?, ?, ?, ?, ?, ?, '{"source":"ui"}')
     ON CONFLICT(id) DO UPDATE SET
       name = excluded.name,
       category_group_id = excluded.category_group_id,
       is_income = excluded.is_income,
       goal_def = excluded.goal_def,
       cleanup_def = excluded.cleanup_def,
       template_settings = excluded.template_settings`,
  )
    .bind(
      id,
      name,
      overrides.income ? 'income' : 'expenses',
      overrides.income ? 1 : 0,
      overrides.goalDef === undefined
        ? null
        : JSON.stringify(overrides.goalDef),
      overrides.cleanupDef === undefined
        ? null
        : JSON.stringify(overrides.cleanupDef),
    )
    .run();
}

async function addIncome(amount = 100000) {
  await DB.batch([
    DB.prepare(
      "INSERT INTO budget_accounts (id, name, offbudget) VALUES ('bank', 'Bank', 0) ON CONFLICT(id) DO NOTHING",
    ),
    DB.prepare(
      `INSERT INTO budget_transactions (id, account_id, date, category_id, amount)
       VALUES ('income-1', 'bank', 20270101, 'pay', ?)`,
    ).bind(amount),
  ]);
}

describe('hosted budget funding and cleanup templates', () => {
  beforeAll(async () => {
    await applyD1Migrations(DB, BUDGET_TEST_MIGRATIONS);
  });

  beforeEach(async () => {
    await DB.exec(`
DELETE FROM budget_transactions;
DELETE FROM budget_accounts;
DELETE FROM budget_categories;
DELETE FROM budget_category_groups;
DELETE FROM budget_records;
UPDATE budget_revisions SET revision = 0;
INSERT INTO budget_category_groups (id, name, is_income) VALUES ('expenses', 'Expenses', 0), ('income', 'Income', 1);
INSERT INTO budget_categories (id, name, category_group_id, is_income) VALUES ('pay', 'Pay', 'income', 1), ('food', 'Food', 'expenses', 0), ('clothes', 'Clothes', 'expenses', 0);
`);
  });

  it('applies fixed funding goals, enforces force mode, and avoids rewriting up-to-date categories', async () => {
    await addIncome();
    await DB.prepare(
      "UPDATE budget_categories SET goal_def = ? WHERE id = 'food'",
    )
      .bind(
        JSON.stringify([
          {
            directive: 'template',
            type: 'periodic',
            amount: 100,
            period: { period: 'month', amount: 1 },
            starting: '2024-01-01',
            priority: 1,
          },
          { directive: 'goal', type: 'goal', amount: 600 },
        ]),
      )
      .run();

    expect(
      await applyFundingTemplates(DB, {
        month: '2027-01',
        force: false,
        today: new Date('2026-12-15T12:00:00Z'),
      }),
    ).toEqual({
      type: 'message',
      message: 'templates-applied',
      count: 1,
    });
    const january = await readBudgetMonth(DB, 202701);
    expect(
      january.groups
        .flatMap(group => group.categories)
        .find(category => category.id === 'food'),
    ).toMatchObject({ budgeted: 10000 });
    expect(
      await DB.prepare(
        "SELECT row_json FROM budget_records WHERE table_name = 'zero_budgets' AND record_key = '202701-food'",
      ).first<{ row_json: string }>(),
    ).toMatchObject({
      row_json: expect.stringContaining('"goal":60000'),
    });

    expect(
      await applyFundingTemplates(DB, {
        month: '2027-01',
        force: false,
        today: new Date('2026-12-15T12:00:00Z'),
      }),
    ).toEqual({ type: 'message', message: 'templates-up-to-date' });

    await DB.prepare(
      "UPDATE budget_categories SET goal_def = ? WHERE id = 'food'",
    )
      .bind(
        JSON.stringify([
          {
            directive: 'template',
            type: 'periodic',
            amount: 250,
            period: { period: 'month', amount: 1 },
            starting: '2024-01-01',
            priority: 1,
          },
        ]),
      )
      .run();
    expect(
      await applyFundingTemplates(DB, {
        month: '2027-01',
        force: true,
        today: new Date('2026-12-15T12:00:00Z'),
      }),
    ).toMatchObject({ message: 'templates-applied' });
    expect(
      (await readBudgetMonth(DB, 202701)).groups
        .flatMap(group => group.categories)
        .find(category => category.id === 'food')?.budgeted,
    ).toBe(25000);
  });

  it('distributes remainder and applies lower-priority categories within available funds', async () => {
    await addIncome(20000);
    await DB.prepare(
      "UPDATE budget_categories SET goal_def = ? WHERE id = 'food'",
    )
      .bind(
        JSON.stringify([
          {
            directive: 'template',
            type: 'simple',
            monthly: 100,
            priority: 1,
          },
          {
            directive: 'template',
            type: 'remainder',
            weight: 1,
            priority: null,
          },
        ]),
      )
      .run();
    await DB.prepare(
      "UPDATE budget_categories SET goal_def = ? WHERE id = 'clothes'",
    )
      .bind(
        JSON.stringify([
          {
            directive: 'template',
            type: 'periodic',
            amount: 50,
            period: { period: 'month', amount: 1 },
            starting: '2024-01-01',
            priority: 2,
          },
        ]),
      )
      .run();
    expect(
      await applyFundingTemplates(DB, {
        month: '2027-01',
        force: true,
        today: new Date('2026-12-15T12:00:00Z'),
      }),
    ).toMatchObject({ message: 'templates-applied', count: 2 });
    const categories = (await readBudgetMonth(DB, 202701)).groups.flatMap(
      group => group.categories,
    );
    expect(categories.find(category => category.id === 'food')?.budgeted).toBe(
      15000,
    );
    expect(
      categories.find(category => category.id === 'clothes')?.budgeted,
    ).toBe(5000);
  });

  it('uses tracking total savings and reports dry-run template contributions', async () => {
    await addIncome(100000);
    await DB.exec(
      `INSERT INTO budget_records VALUES ('preferences', 'budgetType', '{"id":"budgetType","value":"tracking"}');
       INSERT INTO budget_records VALUES ('reflect_budgets', '202701-pay', '{"id":"202701-pay","month":202701,"category":"pay","amount":100000,"carryover":0}');`,
    );
    const templates = [
      {
        directive: 'template' as const,
        type: 'periodic' as const,
        amount: 100,
        period: { period: 'month' as const, amount: 1 },
        starting: '2024-01-01',
        priority: 1,
      },
      {
        directive: 'template' as const,
        type: 'periodic' as const,
        amount: 50,
        period: { period: 'month' as const, amount: 1 },
        starting: '2024-01-01',
        priority: 1,
      },
    ];
    expect(
      await dryRunCategoryTemplate(DB, {
        month: '2027-01',
        categoryId: 'food',
        templates,
        today: new Date('2026-12-15T12:00:00Z'),
      }),
    ).toEqual({ budgeted: 15000, perTemplate: [10000, 5000] });
    await DB.prepare(
      "UPDATE budget_categories SET goal_def = ? WHERE id = 'food'",
    )
      .bind(JSON.stringify(templates))
      .run();
    expect(
      await applyFundingTemplates(DB, {
        month: '2027-01',
        force: true,
        today: new Date('2026-12-15T12:00:00Z'),
      }),
    ).toMatchObject({ message: 'templates-applied' });
    expect(
      await DB.prepare(
        "SELECT row_json FROM budget_records WHERE table_name = 'reflect_budgets' AND record_key = '202701-food'",
      ).first<{ row_json: string }>(),
    ).toMatchObject({ row_json: expect.stringContaining('"amount":15000') });
  });

  it('applies schedule templates from stored schedule rules', async () => {
    await addIncome();
    await DB.batch([
      DB.prepare(
        "INSERT INTO budget_records VALUES ('schedules', 'bill', ?)",
      ).bind(
        JSON.stringify({
          id: 'bill',
          name: 'Bill',
          rule: 'bill-rule',
          completed: 0,
          posts_transaction: 0,
          tombstone: 0,
        }),
      ),
      DB.prepare(
        "INSERT INTO budget_records VALUES ('rules', 'bill-rule', ?)",
      ).bind(
        JSON.stringify({
          id: 'bill-rule',
          stage: null,
          conditionsOp: 'and',
          conditions: [
            {
              field: 'date',
              op: 'is',
              value: {
                frequency: 'monthly',
                start: '2024-01-15',
                interval: 1,
                skipWeekend: false,
                weekendSolveMode: 'before',
              },
            },
            { field: 'amount', op: 'is', type: 'number', value: -10000 },
          ],
          actions: [{ op: 'link-schedule', value: 'bill' }],
          tombstone: 0,
        }),
      ),
    ]);
    await DB.prepare(
      "UPDATE budget_categories SET goal_def = ? WHERE id = 'food'",
    )
      .bind(
        JSON.stringify([
          {
            directive: 'template',
            type: 'schedule',
            scheduleId: 'bill',
            priority: 0,
          },
        ]),
      )
      .run();
    expect(
      await applyFundingTemplates(DB, {
        month: '2027-01',
        force: true,
        today: new Date('2026-12-15T12:00:00Z'),
      }),
    ).toMatchObject({ message: 'templates-applied' });
    expect(
      (await readBudgetMonth(DB, 202701)).groups
        .flatMap(group => group.categories)
        .find(category => category.id === 'food')?.budgeted,
    ).toBe(10000);
  });

  it('returns template validation errors without writing allocations', async () => {
    await addIncome();
    await DB.prepare(
      "UPDATE budget_categories SET goal_def = ? WHERE id = 'food'",
    )
      .bind(
        JSON.stringify([
          {
            directive: 'template',
            type: 'by',
            amount: 1200,
            month: '2023-12',
            annual: false,
            priority: 1,
          },
        ]),
      )
      .run();
    const result = await applyFundingTemplates(DB, {
      month: '2027-01',
      force: true,
      today: new Date('2026-12-15T12:00:00Z'),
    });
    expect(result).toMatchObject({
      sticky: true,
      message: 'template-errors',
    });
    expect(
      await DB.prepare(
        "SELECT COUNT(*) AS count FROM budget_records WHERE table_name = 'zero_budgets'",
      ).first<{ count: number }>(),
    ).toEqual({ count: 0 });
    expect(
      await checkBudgetTemplates(DB, new Date('2027-01-01')),
    ).toMatchObject({
      sticky: true,
      message: 'template-errors',
      pre: expect.stringContaining('Target month has passed'),
    });
  });

  it('runs global cleanup rules and writes the resulting allocations and goals', async () => {
    await addIncome();
    await setupCategory('food', 'Food');
    await setupCategory('clothes', 'Clothes');
    await DB.batch([
      DB.prepare(
        `UPDATE budget_categories SET cleanup_def = ? WHERE id = 'food'`,
      ).bind(JSON.stringify([{ role: 'source', groupId: null }])),
      DB.prepare(
        `UPDATE budget_categories SET cleanup_def = ? WHERE id = 'clothes'`,
      ).bind(JSON.stringify([{ role: 'sink', groupId: null, weight: 1 }])),
      DB.prepare(
        `INSERT INTO budget_records VALUES ('zero_budgets', '202701-food', '{"id":"202701-food","month":202701,"category":"food","amount":5000,"carryover":0}')`,
      ),
      DB.prepare(
        `INSERT INTO budget_transactions (id, account_id, date, category_id, amount) VALUES ('spend', 'bank', 20270102, 'food', -2000)`,
      ),
    ]);
    expect(
      await runCleanupRules(DB, {
        month: '2027-01',
        today: new Date('2026-12-15T12:00:00Z'),
      }),
    ).toEqual({
      type: 'message',
      message: 'cleanup-applied',
      sourceCount: 1,
      sinkCount: 1,
    });
    const categories = (await readBudgetMonth(DB, 202701)).groups.flatMap(
      group => group.categories,
    );
    expect(categories.find(category => category.id === 'food')?.budgeted).toBe(
      2000,
    );
    expect(
      categories.find(category => category.id === 'clothes')?.budgeted,
    ).toBe(98000);
    expect(
      await DB.prepare(
        "SELECT row_json FROM budget_records WHERE table_name = 'zero_budgets' AND record_key = '202701-food'",
      ).first<{ row_json: string }>(),
    ).toMatchObject({ row_json: expect.stringContaining('"goal":2000') });
  });

  it('runs named cleanup group sources, overspending, and sinks', async () => {
    await addIncome();
    await setupCategory('food', 'Food');
    await setupCategory('clothes', 'Clothes');
    await setupCategory('repair', 'Repair');
    await DB.batch([
      DB.prepare(
        `INSERT INTO budget_records VALUES ('cleanup_groups', 'pool', '{"id":"pool","name":"Pool","tombstone":0}')`,
      ),
      DB.prepare(
        `UPDATE budget_categories SET cleanup_def = ? WHERE id = 'food'`,
      ).bind(JSON.stringify([{ role: 'source', groupId: 'pool' }])),
      DB.prepare(
        `UPDATE budget_categories SET cleanup_def = ? WHERE id = 'clothes'`,
      ).bind(JSON.stringify([{ role: 'sink', groupId: 'pool', weight: 1 }])),
      DB.prepare(
        `UPDATE budget_categories SET cleanup_def = ? WHERE id = 'repair'`,
      ).bind(JSON.stringify([{ role: 'overspend', groupId: 'pool' }])),
      DB.prepare(
        `INSERT INTO budget_records VALUES
         ('zero_budgets', '202701-food', '{"id":"202701-food","month":202701,"category":"food","amount":5000,"carryover":0}'),
         ('zero_budgets', '202701-repair', '{"id":"202701-repair","month":202701,"category":"repair","amount":0,"carryover":0}')`,
      ),
      DB.prepare(
        `INSERT INTO budget_transactions (id, account_id, date, category_id, amount) VALUES ('repair-spend', 'bank', 20270102, 'repair', -1500)`,
      ),
    ]);
    expect(
      await runCleanupRules(DB, {
        month: '2027-01',
        today: new Date('2026-12-15T12:00:00Z'),
      }),
    ).toMatchObject({ message: 'cleanup-up-to-date' });
    const categories = (await readBudgetMonth(DB, 202701)).groups.flatMap(
      group => group.categories,
    );
    expect(categories.find(category => category.id === 'food')?.budgeted).toBe(
      0,
    );
    expect(
      categories.find(category => category.id === 'repair')?.budgeted,
    ).toBe(1500);
    expect(
      categories.find(category => category.id === 'clothes')?.budgeted,
    ).toBe(3500);
  });
});
