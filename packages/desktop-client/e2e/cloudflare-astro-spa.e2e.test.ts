import { randomUUID } from 'node:crypto';

import { expect, test } from '@playwright/test';

import { AccountPage } from './page-models/account-page';
import { BudgetPage } from './page-models/budget-page';
import { ConfigurationPage } from './page-models/configuration-page';
import { Navigation } from './page-models/navigation';

const astroUrl = process.env.ACTUAL_ASTRO_SPA_TEST_URL;
if (astroUrl) {
  const url = new URL(astroUrl);
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1') {
    throw new Error('Use a local Astro preview URL at http://127.0.0.1.');
  }
  test.use({ baseURL: url.origin });
}

test('serves the styled Actual budget on a direct SPA route', async ({
  page,
  request,
}) => {
  test.skip(
    !astroUrl,
    'Set ACTUAL_ASTRO_SPA_TEST_URL to the built Astro SPA preview',
  );
  if (!astroUrl) return;

  await page.goto('/budget');
  const configuration = new ConfigurationPage(page);
  await configuration.createTestFile();
  await page.goto('/budget');
  await expect(page.getByTestId('budget-table')).toBeVisible();
  expect(await page.evaluate(() => crossOriginIsolated)).toBe(true);

  const styles = await page.evaluate(() =>
    [...document.styleSheets].some(
      sheet =>
        sheet.href && new URL(sheet.href).pathname.startsWith('/static/css/'),
    ),
  );
  expect(styles).toBe(true);

  const options = { headers: { Accept: 'text/html' } };
  const health = await request.get('/api/health', options);
  expect(health.ok()).toBe(true);
  expect(health.headers()['content-type']).toContain('application/json');

  const unknownApi = await request.get('/api/not-a-route', options);
  const missingAsset = await request.get('/static/missing.js', options);
  expect(unknownApi.status()).toBe(404);
  expect(missingAsset.status()).toBe(404);
});

test('creates a D1 account and edits a transaction in the original React register', async ({
  page,
  baseURL,
}) => {
  test.skip(
    !astroUrl,
    'Set ACTUAL_ASTRO_SPA_TEST_URL to an isolated Astro SPA preview',
  );
  if (!baseURL) throw new Error('Missing preview URL');
  const name = `Checking ${randomUUID()}`;
  await page.goto('/d1/budget');
  await page.getByLabel('Owner token').fill('development-token');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await new Navigation(page).createAccount({
    name,
    balance: 12.34,
    offBudget: false,
  });
  const account = new AccountPage(page);
  const register = page.url();
  expect(new URL(register).pathname).toMatch(/^\/d1\/accounts\/[^/]+$/);
  await expect(account.accountBalance).toHaveText('12.34');
  await account.createSingleTransaction({
    debit: '3.21',
    notes: 'D1 register test',
  });
  const row = account.transactionTableRow.filter({
    hasText: 'D1 register test',
  });
  await expect(row).toBeVisible();
  const notes = row.getByTestId('notes');
  await notes.click();
  const editor = page.locator('[data-testid="notes"] input:focus');
  const saved = page.waitForResponse(
    response =>
      response.url().endsWith('/api/budget/transactions/batch') &&
      response.ok(),
  );
  await editor.fill('Edited in D1');
  await editor.press('Tab');
  await saved;
  await expect(
    account.transactionTableRow.filter({ hasText: 'Edited in D1' }),
  ).toBeVisible();
  await page.reload();
  await expect(page).toHaveURL(register);
  await expect(
    account.transactionTableRow.filter({ hasText: 'Edited in D1' }),
  ).toBeVisible();
  await expect(account.accountBalance).toHaveText('9.13');
});

test('renames, closes and reopens a D1 account after reloads', async ({
  page,
}) => {
  test.skip(
    !astroUrl,
    'Set ACTUAL_ASTRO_SPA_TEST_URL to an isolated Astro SPA preview',
  );
  const navigation = new Navigation(page);
  await page.goto('/d1/budget');
  await page.getByLabel('Owner token').fill('development-token');
  await page.getByRole('button', { name: 'Sign in' }).click();
  const name = `Lifecycle ${randomUUID()}`;
  const account = await navigation.createAccount({
    name,
    balance: 0,
    offBudget: false,
  });
  const register = page.url();
  const renamed = `${name} renamed`;
  await account.createSingleTransaction({ debit: '5.00', notes: 'Debit' });
  await account.createSingleTransaction({ credit: '5.00', notes: 'Credit' });
  await expect(
    account.transactionTableRow.filter({ hasText: 'Credit' }),
  ).toBeVisible();

  await page.getByRole('button', { name: 'Edit account name' }).click();
  const input = page.locator('input:focus');
  await input.fill(renamed);
  await input.press('Enter');
  await expect(account.accountName).toHaveText(renamed);

  await account.clickCloseAccount();
  await page
    .getByTestId('close-account-modal')
    .getByRole('button', { name: 'Close Account', exact: true })
    .click();
  await expect(page.getByTestId('close-account-modal')).not.toBeVisible();
  await page.goto(register);
  await expect(account.accountName).toHaveText(`Closed: ${renamed}`);
  await account.accountMenuButton.click();
  const reopened = page.waitForResponse(
    response =>
      response.url().endsWith('/api/budget/entities/batch') && response.ok(),
  );
  await page.getByRole('button', { name: 'Reopen account' }).click();
  await reopened;
  await expect(account.accountName).toHaveText(renamed);
  await page.reload();
  await account.accountMenuButton.click();
  await expect(
    page.getByRole('button', { name: 'Close account' }),
  ).toBeVisible();
  await expect(
    account.transactionTableRow.filter({ hasText: 'Debit' }),
  ).toBeVisible();
});

test('edits a split line and both sides of a transfer in the React register', async ({
  page,
  request,
}) => {
  test.skip(
    !astroUrl,
    'Set ACTUAL_ASTRO_SPA_TEST_URL to an isolated Astro SPA preview',
  );
  const headers = { Authorization: 'Bearer development-token' };
  const createAccount = async (name: string) => {
    const response = await request.post('/api/budget/accounts', {
      headers,
      data: { name: `${name} ${randomUUID()}`, balance: 0, offBudget: false },
    });
    expect(response.status()).toBe(201);
    return (await response.json()).id;
  };
  const [source, destination] = await Promise.all([
    createAccount('Source'),
    createAccount('Destination'),
  ]);
  const [parent, debit, credit] = Array.from({ length: 3 }, () => randomUUID());
  const date = Number(
    new Date().toISOString().slice(0, 10).replaceAll('-', ''),
  );
  const fixture = await request.post('/api/budget/transactions/batch', {
    headers,
    data: {
      added: [
        {
          id: parent,
          accountId: source,
          date,
          amount: -750,
          notes: 'Split total',
          isParent: true,
        },
        {
          id: randomUUID(),
          accountId: source,
          date,
          amount: -250,
          notes: 'First line',
          isChild: true,
          parentId: parent,
        },
        {
          id: randomUUID(),
          accountId: source,
          date,
          amount: -500,
          notes: 'Second line',
          isChild: true,
          parentId: parent,
        },
        {
          id: debit,
          accountId: source,
          date,
          amount: -1000,
          notes: 'Transfer debit',
          transferredId: credit,
        },
        {
          id: credit,
          accountId: destination,
          date,
          amount: 1000,
          notes: 'Transfer credit',
          transferredId: debit,
        },
      ].map(row => ({
        payeeId: null,
        categoryId: null,
        description: null,
        financialId: null,
        type: null,
        location: null,
        error: null,
        importedDescription: null,
        transferredId: null,
        sortOrder: null,
        ...row,
      })),
    },
  });
  expect(fixture.ok(), await fixture.text()).toBe(true);
  await page.goto(`/d1/accounts/${source}`);
  await page.getByLabel('Owner token').fill('development-token');
  await page.getByRole('button', { name: 'Sign in' }).click();
  const account = new AccountPage(page);
  const row = (note: string) =>
    account.transactionTableRow.filter({ hasText: note });
  await row('First line').getByTestId('notes').click();
  const editor = page.locator('[data-testid="notes"] input:focus');
  const splitSaved = page.waitForResponse(response =>
    response.url().endsWith('/api/budget/linked-entry'),
  );
  await editor.fill('Edited split line');
  await editor.press('Tab');
  expect((await splitSaved).status()).toBe(200);
  await page.reload();
  await expect(row('Edited split line')).toBeVisible();
  await row('Transfer debit').getByTestId('debit').click();
  const amount = page.locator('[data-testid="debit"] input:focus');
  await account.selectInputText(amount);
  await amount.pressSequentially('25.00');
  await amount.press('Tab');
  await expect(account.accountBalance).toHaveText('-32.50');
  await page.reload();
  await expect(row('Edited split line')).toBeVisible();
  await expect(row('Second line')).toBeVisible();
  await expect(account.accountBalance).toHaveText('-32.50');
  await page.goto(`/d1/accounts/${destination}`);
  await expect(row('Transfer credit').getByTestId('credit')).toHaveText(
    '25.00',
  );
  await expect(account.accountBalance).toHaveText('25.00');
});

test('saves allocations and notes from the original Actual grid directly to D1', async ({
  page,
  browser,
  request,
  baseURL,
}) => {
  test.skip(
    !astroUrl,
    'Set ACTUAL_ASTRO_SPA_TEST_URL to an isolated Astro SPA preview',
  );
  const token = 'development-token';
  const headers = { Authorization: `Bearer ${token}` };
  const name = `Groceries ${randomUUID()}`;
  const group = await request.post('/api/budget/categories', {
    headers,
    data: { entity: 'group', operation: 'create', name: 'D1 test' },
  });
  expect(group.status()).toBe(201);
  const created = await request.post('/api/budget/categories', {
    headers,
    data: {
      entity: 'category',
      operation: 'create',
      name,
      groupId: (await group.json()).id,
    },
  });
  expect(created.status()).toBe(201);
  const { id } = await created.json();
  const updated = await request.post('/api/budget/categories', {
    headers,
    data: { entity: 'category', operation: 'update', id, name, hidden: false },
  });
  expect(updated.status()).toBe(200);

  const workerRequests: string[] = [];
  page.on('request', req => {
    if (/browser-server|\.wasm(?:\?|$)/.test(req.url())) {
      workerRequests.push(req.url());
    }
  });
  await page.goto('/d1/budget');
  await page.getByLabel('Owner token').fill(token);
  await page.getByRole('button', { name: 'Sign in' }).click();
  const budget = new BudgetPage(page);
  const row = budget.budgetTable
    .getByTestId('row')
    .filter({ hasText: name })
    .first();
  const cell = row.getByTestId('budget').first();
  await expect(cell).toHaveText('0.00');
  const saved = page.waitForResponse(
    response =>
      new URL(response.url()).pathname === '/api/budget/allocation' &&
      response.request().method() === 'PUT',
  );
  await budget.setBudgetedAmount(name, '42.37');
  const result = await saved;
  expect(result.status()).toBe(200);
  const { month } = result.request().postDataJSON();
  expect(
    (
      await page.request.put('/api/budget/allocation', {
        data: { month, category: id, amount: 0, mode: 'envelope' },
      })
    ).status(),
  ).toBe(403);
  await expect(cell).toHaveText('42.37');
  await page.reload();
  await expect(cell).toHaveText('42.37');
  expect(workerRequests).toEqual([]);

  const noteText = `D1 note ${randomUUID()}`;
  await budget.budgetSummary
    .getByRole('button', { name: 'View notes' })
    .first()
    .press('Enter');
  const noteEditor = page.getByPlaceholder('Notes (markdown supported)');
  await noteEditor.fill(noteText);
  const noteSave = page.waitForResponse(
    response =>
      new URL(response.url()).pathname === '/api/budget/notes' &&
      response.request().method() === 'PUT',
  );
  await noteEditor.press('Escape');
  expect((await noteSave).status()).toBe(200);

  const reader = await browser.newContext({
    baseURL,
    viewport: page.viewportSize() ?? undefined,
  });
  try {
    const second = await reader.newPage();
    await second.goto('/d1/budget');
    await second.getByLabel('Owner token').fill(token);
    await second.getByRole('button', { name: 'Sign in' }).click();
    await expect(
      second
        .getByTestId('budget-table')
        .getByTestId('row')
        .filter({ hasText: name })
        .first()
        .getByTestId('budget')
        .first(),
    ).toHaveText('42.37');
    await new BudgetPage(second).budgetSummary
      .getByRole('button', { name: 'View notes' })
      .first()
      .press('Enter');
    await expect(
      second.getByPlaceholder('Notes (markdown supported)'),
    ).toHaveValue(noteText);
  } finally {
    await reader.close();
  }
});
