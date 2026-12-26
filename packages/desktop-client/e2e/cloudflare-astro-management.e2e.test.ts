import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';

import type { APIRequestContext, Page } from '@playwright/test';
import { expect, test } from '@playwright/test';

import { AccountPage } from './page-models/account-page';
import { BudgetPage } from './page-models/budget-page';
import { ConfigurationPage } from './page-models/configuration-page';
import { Navigation } from './page-models/navigation';

const astroUrl = process.env.ACTUAL_ASTRO_SPA_TEST_URL;
const token = 'development-token';
const headers = { Authorization: `Bearer ${token}` };

if (astroUrl) {
  const url = new URL(astroUrl);
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1') {
    throw new Error('Use a local Astro preview URL at http://127.0.0.1.');
  }
  test.use({ baseURL: url.origin });
}

function skipWithoutPreview() {
  test.skip(
    !astroUrl,
    'Set ACTUAL_ASTRO_SPA_TEST_URL to an isolated Astro SPA preview',
  );
}

async function signIn(page: Page, path: string) {
  await page.goto(path);
  await page.getByLabel('Owner token').fill(token);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect.poll(() => new URL(page.url()).pathname).toBe(path);
}

async function createCategory(request: APIRequestContext, name: string) {
  const group = await request.post('/api/budget/categories', {
    headers,
    data: {
      entity: 'group',
      operation: 'create',
      name: `Group ${randomUUID().slice(0, 8)}`,
    },
  });
  expect(group.status(), await group.text()).toBe(201);
  const groupId = (await group.json()).id as string;
  const category = await request.post('/api/budget/categories', {
    headers,
    data: {
      entity: 'category',
      operation: 'create',
      name,
      groupId,
    },
  });
  expect(category.status(), await category.text()).toBe(201);
  return {
    id: (await category.json()).id as string,
    groupId,
  };
}

async function incomeCategoryId(
  request: APIRequestContext,
  fallbackName: string,
) {
  const response = await request.get('/api/budget/categories', { headers });
  expect(response.ok()).toBe(true);
  const { groups } = (await response.json()) as {
    groups: Array<{
      income: number;
      categories: Array<{ id: string; income: number }>;
    }>;
  };
  const existing = groups
    .find(group => group.income)
    ?.categories.find(category => category.income);
  if (existing) return existing.id;
  const created = await createCategory(request, fallbackName);
  const updated = await request.post('/api/budget/entities/batch', {
    headers,
    data: {
      categoryGroups: {
        updated: [{ id: created.groupId, isIncome: true }],
      },
      categories: {
        updated: [{ id: created.id, isIncome: true }],
      },
    },
  });
  expect(updated.status(), await updated.text()).toBe(200);
  return created.id;
}

test('creates a rule, applies it to a new register transaction, and deletes it', async ({
  page,
  request,
}) => {
  skipWithoutPreview();
  const suffix = randomUUID().slice(0, 8);
  const marker = `hosted rule ${suffix}`;
  const categoryName = `Rule category ${suffix}`;
  const { id: categoryId } = await createCategory(request, categoryName);

  await signIn(page, '/d1/rules');
  await page.getByRole('button', { name: 'Create new rule' }).click();
  const modal = page.getByTestId('edit-rule-modal');
  await expect(modal).toBeVisible();

  const condition = modal
    .getByTestId('condition-list')
    .getByTestId('editor-row')
    .first();
  await condition.getByTestId('field-select').getByRole('button').click();
  await page
    .locator('[data-popover]')
    .getByRole('button', { name: 'notes', exact: true })
    .click();
  await condition.getByTestId('op-select').getByRole('button').click();
  await page
    .locator('[data-popover]')
    .getByRole('button', { name: 'contains', exact: true })
    .click();
  await condition.getByRole('textbox').fill(marker);

  const action = modal
    .getByTestId('action-list')
    .getByTestId('editor-row')
    .first();
  const actionInput = action.getByRole('textbox');
  await actionInput.fill(categoryName);
  await expect(page.locator('[data-popover]')).toContainText(categoryName);
  await page.keyboard.press('Enter');
  await modal.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(modal).toHaveCount(0);

  const rulesTable = page.getByTestId('table');
  const ruleRow = rulesTable
    .getByTestId('row')
    .filter({ hasText: marker })
    .first();
  await expect(ruleRow).toContainText(marker);
  await expect(ruleRow).toContainText(categoryName);
  const stored = await request.post('/api/budget/rules', {
    headers,
    data: { action: 'list' },
  });
  expect(stored.ok()).toBe(true);
  const storedRules = (await stored.json()) as Array<{
    conditions: Array<{ field: string; value: unknown }>;
    actions: Array<{ field: string; value: unknown }>;
  }>;
  expect(storedRules).toContainEqual(
    expect.objectContaining({
      conditions: [expect.objectContaining({ field: 'notes', value: marker })],
      actions: [
        expect.objectContaining({ field: 'category', value: categoryId }),
      ],
    }),
  );

  const account = await request.post('/api/budget/accounts', {
    headers,
    data: { name: `Rule account ${suffix}`, balance: 0, offBudget: false },
  });
  expect(account.status(), await account.text()).toBe(201);
  const accountId = (await account.json()).id as string;
  await page.goto(`/d1/accounts/${accountId}`);
  const register = new AccountPage(page);
  await register.waitFor();
  await expect(register.accountName).toContainText(`Rule account ${suffix}`);
  await register.createSingleTransaction({
    notes: marker,
    debit: '12.34',
  });
  const transaction = register.transactionTableRow.filter({
    hasText: marker,
  });
  await expect(transaction.getByTestId('category')).toHaveText(categoryName);
  await expect(transaction.getByTestId('debit')).toHaveText('12.34');
  await page.reload();
  await expect(
    register.transactionTableRow
      .filter({ hasText: marker })
      .getByTestId('category'),
  ).toHaveText(categoryName);

  await page.goto('/d1/rules');
  await page.getByPlaceholder('Filter rules...').fill(marker);
  const persistedRow = page
    .getByTestId('table')
    .getByTestId('row')
    .filter({ hasText: marker })
    .first();
  await persistedRow.click({ button: 'right' });
  await page.getByRole('menu').getByRole('button', { name: 'Delete' }).click();
  await expect(persistedRow).toHaveCount(0);
  await page.reload();
  await expect(
    page.getByTestId('table').getByTestId('row').filter({ hasText: marker }),
  ).toHaveCount(0);
});

test('applies funding templates and end-of-month cleanup from the hosted month menu', async ({
  page,
  request,
}) => {
  skipWithoutPreview();
  const suffix = randomUUID().slice(0, 8);
  const categoryName = `Template category ${suffix}`;
  const { id: categoryId } = await createCategory(request, categoryName);
  const incomeId = await incomeCategoryId(request, `Template income ${suffix}`);
  const goal = [
    {
      directive: 'template',
      type: 'simple',
      priority: 1,
      monthly: 25,
    },
  ];
  const saved = await request.post('/api/budget/automations', {
    headers,
    data: {
      action: 'save',
      entries: [
        {
          id: categoryId,
          templates: goal,
          cleanup: [{ role: 'source', groupId: null }],
        },
      ],
    },
  });
  expect(saved.status(), await saved.text()).toBe(204);

  await signIn(page, '/d1/budget');
  const budget = new BudgetPage(page);
  const month = await page
    .getByTestId('selected-budget-month')
    .first()
    .getAttribute('data-month');
  expect(month).toMatch(/^\d{4}-\d{2}$/);
  if (!month) throw new Error('Expected a selected budget month');
  const account = await request.post('/api/budget/accounts', {
    headers,
    data: { name: `Income ${suffix}`, balance: 0, offBudget: false },
  });
  expect(account.status(), await account.text()).toBe(201);
  const accountId = (await account.json()).id as string;
  const incomeTransaction = await request.post(
    '/api/budget/transactions/batch',
    {
      headers,
      data: {
        added: [
          {
            id: randomUUID(),
            date: Number(month.replace('-', '') + '15'),
            accountId,
            categoryId: incomeId,
            amount: 100000,
            notes: 'Template income',
            payeeId: null,
            description: null,
            financialId: null,
            type: null,
            location: null,
            error: null,
            importedDescription: null,
            transferredId: null,
            sortOrder: null,
            tombstone: false,
            startingBalanceFlag: false,
            isParent: false,
            isChild: false,
            cleared: false,
          },
        ],
      },
    },
  );
  expect(incomeTransaction.status(), await incomeTransaction.text()).toBe(200);
  await page.reload();
  const row = budget.budgetTable
    .getByTestId('row')
    .filter({ hasText: categoryName })
    .first();
  const budgeted = row.getByTestId('budget').first();
  await expect(budgeted).toHaveText('0.00');

  const openMonthMenu = async () => {
    const summary = page.locator(
      `[data-testid="budget-summary"][data-month="${month}"]`,
    );
    await summary.getByRole('button', { name: 'Menu' }).click();
    return page.getByRole('menu');
  };
  const menu = await openMonthMenu();
  await expect(
    menu.getByRole('button', { name: 'Check templates' }),
  ).toBeVisible();
  const applied = page.waitForResponse(
    response =>
      new URL(response.url()).pathname === '/api/budget/templates' &&
      response.request().postDataJSON()?.action === 'apply',
  );
  await menu
    .getByRole('button', { name: 'Apply budget template', exact: true })
    .click();
  expect((await applied).status()).toBe(200);
  await expect(budgeted).toHaveText('25.00');
  await page.reload();
  await expect(
    budget.budgetTable
      .getByTestId('row')
      .filter({ hasText: categoryName })
      .first()
      .getByTestId('budget')
      .first(),
  ).toHaveText('25.00');

  const cleanupMenu = await openMonthMenu();
  const cleaned = page.waitForResponse(
    response =>
      new URL(response.url()).pathname === '/api/budget/templates' &&
      response.request().postDataJSON()?.action === 'cleanup',
  );
  await cleanupMenu
    .getByRole('button', { name: 'End of month cleanup', exact: true })
    .click();
  expect((await cleaned).status()).toBe(200);
  await expect(
    budget.budgetTable
      .getByTestId('row')
      .filter({ hasText: categoryName })
      .first()
      .getByTestId('budget')
      .first(),
  ).toHaveText('0.00');
  await page.reload();
  await expect(
    budget.budgetTable
      .getByTestId('row')
      .filter({ hasText: categoryName })
      .first()
      .getByTestId('budget')
      .first(),
  ).toHaveText('0.00');
});

test('restores a hosted account in a fresh standard Actual client', async ({
  page,
  request,
  browser,
}, testInfo) => {
  skipWithoutPreview();
  const name = `Portable ${randomUUID().slice(0, 8)}`;
  const account = await request.post('/api/budget/accounts', {
    headers,
    data: { name, balance: 12345, offBudget: false },
  });
  expect(account.status(), await account.text()).toBe(201);
  await signIn(page, '/d1/settings');
  const downloading = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export Actual ZIP' }).click();
  const download = await downloading;
  expect(download.suggestedFilename()).toMatch(/\.zip$/);
  const file = testInfo.outputPath('budget.zip');
  await download.saveAs(file);

  const standard = await browser.newPage();
  try {
    await standard.goto(`http://localhost:${process.env.E2E_PORT || 3001}`);
    const budget = await new ConfigurationPage(standard).importBudget(
      'Actual',
      file,
    );
    await budget.waitFor();
    const restored = await new Navigation(standard).goToAccountPage(name);
    await expect(restored.accountBalance).toHaveText('123.45');
  } finally {
    await standard.close();
  }
});

test('starts the hosted tour, renames the budget, switches files, and exports a snapshot', async ({
  page,
}) => {
  skipWithoutPreview();
  const renamed = `Hosted Budget ${randomUUID().slice(0, 8)}`;
  await signIn(page, '/d1/budget');

  await page.getByRole('button', { name: 'Help', exact: true }).click();
  await page
    .getByRole('menu')
    .getByRole('button', { name: 'Take a tour', exact: true })
    .click();
  const tooltip = page.getByTestId('tour-tooltip');
  await expect(tooltip).toContainText('Welcome to Actual!');
  await expect(tooltip).toContainText('1 of 8');
  await tooltip.getByRole('button', { name: 'Skip tour' }).click();
  await expect(tooltip).toHaveCount(0);

  await page.getByTestId('budget-name').click({ button: 'right' });
  await page
    .getByRole('menu')
    .getByRole('button', { name: 'Rename budget' })
    .click();
  const input = page.locator('input:focus');
  await input.fill(renamed);
  await input.press('Enter');
  await expect(page.getByTestId('budget-name')).toContainText(renamed);
  await page.reload();
  await expect(page.getByTestId('budget-name')).toContainText(renamed);

  await page.getByTestId('budget-name').click({ button: 'right' });
  await page
    .getByRole('menu')
    .getByRole('button', { name: 'Switch file' })
    .click();
  await expect(page).toHaveURL(/\/d1\/files$/);
  await expect(page.getByText('Files', { exact: true })).toBeVisible();
  const card = page.getByText(renamed, { exact: true }).last();
  await expect(card).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'Create new file' }),
  ).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Import file' })).toHaveCount(
    0,
  );
  await card.click();
  await expect(page).toHaveURL(/\/d1\/budget$/);

  await page.goto('/d1/settings');
  await expect(
    page.getByRole('button', { name: 'Export data', exact: true }),
  ).toBeVisible();
  const downloading = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export data', exact: true }).click();
  const download = await downloading;
  const filename = download.suggestedFilename();
  expect(filename).toMatch(/^\d{4}-\d{2}-\d{2}-.+\.json$/);
  expect(filename).toContain(renamed);
  const downloadPath = await download.path();
  expect(downloadPath).not.toBeNull();
  const snapshot = JSON.parse(await readFile(downloadPath!, 'utf8')) as {
    accounts: unknown[];
    categories: unknown[];
    revision: number;
  };
  expect(Array.isArray(snapshot.accounts)).toBe(true);
  expect(Array.isArray(snapshot.categories)).toBe(true);
  expect(typeof snapshot.revision).toBe('number');
});

test('shows server settings and supports hosted command bar and navigation shortcuts', async ({
  page,
  request,
}) => {
  skipWithoutPreview();
  await signIn(page, '/d1/settings');
  await expect(page.getByTestId('settings')).toContainText(
    'Server version: v99.9.9',
  );
  await expect(
    page.getByText('Display a notification when updates are available'),
  ).toHaveCount(0);
  await expect(page.getByTestId('settings')).not.toContainText(
    'New version available',
  );

  await page.keyboard.press('ControlOrMeta+k');
  const commandBar = page.getByRole('combobox', { name: 'Command Bar' });
  await expect(commandBar).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(commandBar).toHaveCount(0);

  await page.goto('/d1/reports');
  await expect(page.getByTestId('reports-page')).toBeVisible();
  await page.evaluate(() => {
    document.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: '1',
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
  });
  await expect(page).toHaveURL(/\/d1\/budget$/);

  const suffix = randomUUID().slice(0, 8);
  const groupResponse = await request.post('/api/budget/categories', {
    headers,
    data: {
      entity: 'group',
      operation: 'create',
      name: `Sorted group ${suffix}`,
    },
  });
  expect(groupResponse.status()).toBe(201);
  const groupId = (await groupResponse.json()).id as string;
  const categoryIds: string[] = [];
  for (const name of [
    `Zebra ${suffix}`,
    `Alpha ${suffix}`,
    `Mango ${suffix}`,
  ]) {
    const created = await request.post('/api/budget/categories', {
      headers,
      data: {
        entity: 'category',
        operation: 'create',
        name,
        groupId,
      },
    });
    expect(created.status()).toBe(201);
    categoryIds.push((await created.json()).id as string);
  }
  const sorted = await request.post('/api/budget/categories', {
    headers,
    data: { action: 'sort', groupId, direction: 'asc' },
  });
  expect(sorted.status()).toBe(204);
  const categoriesResponse = await request.get('/api/budget/categories', {
    headers,
  });
  const categories = (await categoriesResponse.json()) as {
    groups: Array<{
      id: string;
      categories: Array<{ id: string; name: string }>;
    }>;
  };
  expect(
    categories.groups
      .find(group => group.id === groupId)
      ?.categories.map(category => category.name),
  ).toEqual([`Alpha ${suffix}`, `Mango ${suffix}`, `Zebra ${suffix}`]);

  const target = categoryIds[0];
  const before = await request.post('/api/budget/categories', {
    headers,
    data: { action: 'must-transfer', id: target },
  });
  expect((await before.json()).data).toBe(false);
  const allocated = await request.put('/api/budget/allocation', {
    headers,
    data: { month: '2027-01', category: target, amount: 100, mode: 'envelope' },
  });
  expect(allocated.status(), await allocated.text()).toBe(200);
  const after = await request.post('/api/budget/categories', {
    headers,
    data: { action: 'must-transfer', id: target },
  });
  expect((await after.json()).data).toBe(true);
});
