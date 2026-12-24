// oxlint-disable-next-line actual/no-extraneous-dependencies
import { applyD1Migrations, env } from 'cloudflare:test';
import { Schema } from 'effect';
import { beforeAll, describe, expect, it } from 'vitest';

import { CategoryAutomation } from '../src/budget/budget-automation-schema';
import {
  getCategoryAutomation,
  importCategoryAutomation,
  saveCategoryAutomations,
} from '../src/budget/budget-automations';

const { DB, BUDGET_TEST_MIGRATIONS } = env as typeof env & {
  DB: D1Database;
  BUDGET_TEST_MIGRATIONS: Parameters<typeof applyD1Migrations>[1];
};
const isAutomation = Schema.is(CategoryAutomation);

async function note(id: string, text: string) {
  await DB.prepare(
    "INSERT OR REPLACE INTO budget_records VALUES ('notes', ?, json_object('note', ?))",
  )
    .bind(id, text)
    .run();
}

describe('structured hosted budget automations', () => {
  beforeAll(async () => {
    await applyD1Migrations(DB, BUDGET_TEST_MIGRATIONS);
    await DB.batch([
      DB.prepare(
        "INSERT INTO budget_category_groups (id, name) VALUES ('group', 'Group')",
      ),
      DB.prepare(
        "INSERT INTO budget_categories (id, name, category_group_id) VALUES ('travel', 'Travel', 'group'), ('food', 'Food', 'group'), ('repair', 'Repair', 'group')",
      ),
    ]);
  });

  it('rejects invalid dates, unknown rule variants and nonpositive weights', () => {
    expect(
      isAutomation({
        id: 'travel',
        templates: [
          {
            directive: 'template',
            type: 'periodic',
            amount: 100,
            period: { period: 'month', amount: 1 },
            starting: '2026-02-31',
            priority: 0,
          },
        ],
      }),
    ).toBe(false);
    expect(
      isAutomation({
        id: 'travel',
        templates: [{ type: 'error', directive: 'error' }],
      }),
    ).toBe(false);
    expect(
      isAutomation({
        id: 'travel',
        templates: [],
        cleanup: [{ role: 'sink', groupId: null, weight: 0 }],
      }),
    ).toBe(false);
  });

  it('imports legacy directives once, keeps the note, and stores structured edits independently', async () => {
    const text =
      'Trip savings\n#goal 600\n#template 25 up to 500\n#cleanup Travel sink 2';
    await note('travel', text);
    const imported = await importCategoryAutomation(DB, 'travel');
    expect(imported.status).toBe('imported');
    if (imported.status !== 'imported') {
      throw new Error('Expected an imported category');
    }
    expect(imported.data).toMatchObject({
      templates: [
        { type: 'goal', amount: 600, description: 'Trip savings' },
        { type: 'simple', monthly: 25, limit: { hold: false, amount: 500 } },
      ],
      cleanup: [{ role: 'sink', weight: 2, groupId: expect.any(String) }],
    });
    expect(
      await DB.prepare(
        "SELECT row_json ->> 'note' AS note FROM budget_records WHERE table_name = 'notes' AND record_key = 'travel'",
      ).first('note'),
    ).toBe(text);
    expect(
      await saveCategoryAutomations(DB, [
        {
          ...imported.data,
          templates: [{ type: 'goal', directive: 'goal', amount: 700 }],
        },
      ]),
    ).toBe(true);
    await note('travel', '#goal 100');
    expect(await importCategoryAutomation(DB, 'travel')).toEqual({
      status: 'alreadyImported',
    });
    expect(await getCategoryAutomation(DB, 'travel')).toMatchObject({
      imported: true,
      templates: [{ amount: 700 }],
      cleanup: imported.data.cleanup,
    });
  });

  it('does not partially save if a referenced cleanup group is missing', async () => {
    expect(
      await saveCategoryAutomations(DB, [
        {
          id: 'food',
          templates: [{ type: 'goal', directive: 'goal', amount: 100 }],
        },
        {
          id: 'repair',
          templates: [],
          cleanup: [{ role: 'source', groupId: 'not-found' }],
        },
      ]),
    ).toBe(false);
    expect(await getCategoryAutomation(DB, 'food')).toMatchObject({
      templates: [],
      imported: false,
    });
  });

  it('does not import only the valid part of a malformed note', async () => {
    await note('repair', '#goal 400\n#template invalid rule');
    expect(await importCategoryAutomation(DB, 'repair')).toEqual({
      status: 'invalid',
      lines: [2],
    });
    expect(await getCategoryAutomation(DB, 'repair')).toMatchObject({
      templates: [],
      imported: false,
    });
  });
});
