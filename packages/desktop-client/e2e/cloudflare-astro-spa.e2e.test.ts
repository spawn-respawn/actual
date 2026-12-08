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

test('persists a setting in a new D1 browser session', async ({
  page,
  browser,
  baseURL,
}) => {
  test.skip(!astroUrl, 'Use an isolated Astro SPA preview');
  await page.goto('/d1/settings');
  await page.getByLabel('Owner token').fill('development-token');
  await page.getByRole('button', { name: 'Sign in' }).click();
  const checkbox = page.getByRole('checkbox', { name: 'Hide decimal places' });
  const original = await checkbox.isChecked();
  const saved = page.waitForResponse(
    response =>
      response.url().endsWith('/api/budget/preferences') &&
      response.request().method() === 'PUT',
  );
  await checkbox.click();
  expect((await saved).status()).toBe(204);
  await expect(checkbox).toBeChecked({ checked: !original });
  const context = await browser.newContext({ baseURL });
  try {
    const reopened = await context.newPage();
    await reopened.goto('/d1/settings');
    await reopened.getByLabel('Owner token').fill('development-token');
    await reopened.getByRole('button', { name: 'Sign in' }).click();
    await expect(
      reopened.getByRole('checkbox', { name: 'Hide decimal places' }),
    ).toBeChecked({ checked: !original });
  } finally {
    await context.close();
    const restored = page.waitForResponse(
      response =>
        response.url().endsWith('/api/budget/preferences') &&
        response.request().method() === 'PUT',
    );
    await checkbox.click();
    expect((await restored).status()).toBe(204);
    await expect(checkbox).toBeChecked({ checked: original });
  }
});

test('reopens the authenticated D1 budget at mobile width', async ({
  page,
}) => {
  test.skip(!astroUrl, 'Use an isolated Astro SPA preview');
  await page.setViewportSize({ width: 390, height: 844 });
  const workerRequests: string[] = [];
  page.on('request', request => {
    if (/browser-server|\.wasm(?:\?|$)/.test(request.url())) {
      workerRequests.push(request.url());
    }
  });
  await page.goto('/d1/budget');
  const token = page.getByLabel('Owner token');
  await token.fill('development-token');
  await token.press('Enter');
  await expect(
    page.getByRole('link', { name: 'Schedules', exact: true }),
  ).toBeVisible();
  await page.reload();
  await expect(
    page.getByRole('link', { name: 'Schedules', exact: true }),
  ).toBeVisible();
  await expect(page.getByLabel('Owner token')).not.toBeVisible();
  expect(workerRequests).toEqual([]);
});

test('keeps the selected D1 budget month when switching layouts', async ({
  page,
}) => {
  test.skip(!astroUrl, 'Use an isolated Astro SPA preview');
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/d1/budget');
  const token = page.getByLabel('Owner token');
  await token.fill('development-token');
  await token.press('Enter');

  const table = page.getByTestId('budget-table');
  const desktopMonth = page.getByTestId('selected-budget-month').first();
  const mobileMonth = page.locator('button[data-month]');
  await expect(table).toBeVisible();
  await expect(desktopMonth).toHaveAttribute('data-month', /^\d{4}-\d{2}$/);
  const initialMonth = await desktopMonth.getAttribute('data-month');

  await page.setViewportSize({ width: 390, height: 844 });
  const previousMonth = page.getByRole('button', { name: 'Previous month' });
  await expect(previousMonth).toBeVisible();
  await expect(desktopMonth).toHaveCount(0);
  await expect(table).toBeVisible();
  await expect(mobileMonth).toHaveAttribute('data-month', initialMonth ?? '');
  await previousMonth.click();
  await expect(mobileMonth).not.toHaveAttribute(
    'data-month',
    initialMonth ?? '',
  );
  const compactMonth = await mobileMonth.getAttribute('data-month');

  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(table).toBeVisible();
  await expect(previousMonth).toHaveCount(0);
  await expect(desktopMonth).toHaveAttribute('data-month', compactMonth ?? '');
  await expect(page).toHaveURL(/\/d1\/budget$/);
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
  await page.getByLabel('Owner token').press('Enter');
  await expect(page).toHaveURL(/\/d1\/budget$/);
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

test('creates and removes split and transfer transactions in the React register', async ({
  page,
  request,
}) => {
  test.skip(!astroUrl, 'Use an isolated Astro SPA preview');
  const destination = `Transfer destination ${randomUUID()}`;
  const created = await request.post('/api/budget/accounts', {
    headers: { Authorization: 'Bearer development-token' },
    data: { name: destination, balance: 0, offBudget: false },
  });
  expect(created.status()).toBe(201);
  const { id: destinationId } = await created.json();
  await page.goto('/d1/budget');
  await page.getByLabel('Owner token').fill('development-token');
  await page.getByRole('button', { name: 'Sign in' }).click();
  const account = await new Navigation(page).createAccount({
    name: `Linked entries ${randomUUID()}`,
    balance: 0,
    offBudget: false,
  });
  const source = page.url();
  await account.createSplitTransaction([
    { notes: 'New split', debit: '12.00' },
    { debit: '5.00' },
    { debit: '7.00' },
  ]);
  await expect(account.accountBalance).toHaveText('-12.00');
  await account.createSingleTransaction({
    payee: destination,
    notes: 'New transfer',
    debit: '4.00',
  });
  await expect(account.accountBalance).toHaveText('-16.00');
  await page.goto(`/d1/accounts/${destinationId}`);
  await expect(account.accountBalance).toHaveText('4.00');
  await page.goto(source);
  await account.transactionTableRow
    .filter({ hasText: 'New transfer' })
    .click({ button: 'right' });
  await page.getByText('Delete', { exact: true }).click();
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(account.accountBalance).toHaveText('-12.00');
  await account.transactionTableRow
    .filter({ hasText: 'New split' })
    .click({ button: 'right' });
  await page.getByText('Delete', { exact: true }).click();
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(account.accountBalance).toHaveText('0.00');
  await page.goto(`/d1/accounts/${destinationId}`);
  await expect(account.accountBalance).toHaveText('0.00');
});

test('imports a CSV statement and replays the import in the D1 register', async ({
  page,
}) => {
  test.skip(!astroUrl, 'Use an isolated Astro SPA preview');
  await page.goto('/d1/budget');
  await page.getByLabel('Owner token').fill('development-token');
  await page.getByRole('button', { name: 'Sign in' }).click();
  const account = await new Navigation(page).createAccount({
    name: `Statement ${randomUUID()}`,
    balance: 0,
    offBudget: false,
  });
  const choose = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Import', exact: true }).click();
  await (
    await choose
  ).setFiles({
    name: 'statement.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(
      'Date,Payee,Amount\n2027-01-18,Statement store,-42.37\n',
    ),
  });
  await page.getByRole('button', { name: /Import 1 transaction/ }).click();
  await expect(account.accountBalance).toHaveText('-42.37');
  await page.reload();
  await expect(account.accountBalance).toHaveText('-42.37');
  await page.keyboard.press('ControlOrMeta+z');
  await expect(account.accountBalance).toHaveText('0.00');
  await page.keyboard.press('ControlOrMeta+Shift+z');
  await expect(account.accountBalance).toHaveText('-42.37');
});

test('applies a persisted D1 saved filter in the register after reload', async ({
  page,
  request,
}) => {
  test.skip(!astroUrl, 'Use an isolated Astro SPA preview');
  const suffix = randomUUID();
  const name = `Groceries ${suffix}`;
  const matching = `Groceries trip ${suffix}`;
  const excluded = `Hardware trip ${suffix}`;
  await page.goto('/d1/budget');
  await page.getByLabel('Owner token').fill('development-token');
  await page.getByLabel('Owner token').press('Enter');
  await new Navigation(page).createAccount({
    name: `Filter account ${suffix}`,
    balance: 0,
    offBudget: false,
  });
  const account = new AccountPage(page);
  await account.createSingleTransaction({ debit: '3.21', notes: matching });
  await account.createSingleTransaction({ debit: '4.56', notes: excluded });
  const filter = await request.post('/api/budget/filters', {
    headers: { Authorization: 'Bearer development-token' },
    data: {
      action: 'create',
      filter: {
        name,
        conditions: [
          {
            field: 'notes',
            op: 'contains',
            value: 'Groceries',
            type: 'string',
          },
        ],
        conditionsOp: 'and',
      },
    },
  });
  expect(filter.ok(), await filter.text()).toBe(true);
  await page.reload();
  await expect(
    account.transactionTableRow.filter({ hasText: excluded }),
  ).toBeVisible();
  const savedFilter = await account.filterBy('Saved');
  await page.getByText(name, { exact: true }).click();
  await savedFilter.applyButton.click();
  await expect(
    account.transactionTableRow.filter({ hasText: matching }),
  ).toBeVisible();
  await expect(
    account.transactionTableRow.filter({ hasText: excluded }),
  ).not.toBeVisible();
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
  const closed = page.waitForResponse(
    response =>
      response.url().endsWith('/api/budget/entities/batch') && response.ok(),
  );
  await page
    .getByTestId('close-account-modal')
    .getByRole('button', { name: 'Close Account', exact: true })
    .click();
  await closed;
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

for (const layout of ['desktop', 'mobile'] as const) {
  test(`bulk edits both sides of a D1 transfer on ${layout}`, async ({
    page,
    request,
    browser,
    baseURL,
  }) => {
    test.skip(!astroUrl, 'Use an isolated Astro SPA preview');
    const mobile = layout === 'mobile';
    const viewport = mobile
      ? { width: 390, height: 844 }
      : { width: 1280, height: 800 };
    await page.setViewportSize(viewport);
    const headers = { Authorization: 'Bearer development-token' };
    const suffix = randomUUID();
    const names = [`Source ${suffix}`, `Destination ${suffix}`];
    const accounts: string[] = [];
    for (const name of names) {
      const response = await request.post('/api/budget/accounts', {
        headers,
        data: { name, balance: 0, offBudget: false },
      });
      expect(response.status()).toBe(201);
      accounts.push((await response.json()).id);
    }
    const [source, destination] = accounts;
    const payees = await request.get('/api/budget/register?kind=payees', {
      headers,
    });
    expect(payees.ok()).toBe(true);
    const { data }: { data: { id: string; transfer_acct: string }[] } =
      await payees.json();
    await page.goto('/d1/accounts');
    await page.getByLabel('Owner token').fill('development-token');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByLabel('Owner token')).not.toBeVisible();
    const id = randomUUID();
    const fixture = await page.request.post('/api/budget/transactions/batch', {
      headers: { Origin: new URL(page.url()).origin },
      data: {
        added: [
          {
            id,
            accountId: source,
            payeeId: data.find(payee => payee.transfer_acct === destination)
              ?.id,
            date: Number(
              new Date().toISOString().slice(0, 10).replaceAll('-', ''),
            ),
            amount: -1234,
            notes: `Original ${suffix}`,
          },
        ],
      },
    });
    expect(fixture.status(), await fixture.text()).toBe(200);

    const readPair = async () => {
      const entries = [];
      for (const account of accounts) {
        const response = await request.get(
          `/api/budget/register?account=${account}`,
          { headers },
        );
        expect(response.ok()).toBe(true);
        const {
          data,
        }: {
          data: {
            id: string;
            transfer_id: string;
            amount: number;
            cleared: number;
            notes: string;
          }[];
        } = await response.json();
        const entry = data.find(row => row.transfer_id);
        if (!entry) {
          throw new Error('Expected a linked transfer in each account');
        }
        const { id, transfer_id, amount, cleared, notes } = entry;
        entries.push({ id, transfer_id, amount, cleared, notes });
      }
      return entries;
    };
    const before = await readPair();
    expect(before.map(row => row.amount)).toEqual([-1234, 1234]);
    expect(before.map(row => row.transfer_id)).toEqual([
      before[1].id,
      before[0].id,
    ]);

    const account = new AccountPage(page);
    const openRegister = async (registerPage: typeof page) => {
      if (mobile) {
        const allAccounts = registerPage.getByRole('button', {
          name: 'View All accounts transactions',
        });
        await allAccounts.click();
      }
    };
    await page.reload();
    await openRegister(page);
    if (mobile) {
      const rows = page
        .getByRole('option')
        .filter({ hasText: `Original ${suffix}` });
      await expect(rows).toHaveCount(2);
      const debitRow = rows.filter({ hasText: names[1] });
      const creditRow = rows.filter({ hasText: names[0] });
      const bounds = await debitRow.boundingBox();
      if (!bounds) {
        throw new Error('Expected a visible transfer row');
      }
      await page.mouse.move(
        bounds.x + bounds.width / 2,
        bounds.y + bounds.height / 2,
      );
      await page.mouse.down();
      await expect(page.getByText('1 transaction selected')).toBeVisible();
      await page.mouse.up();
      await creditRow.click();
      await expect(page.getByText('2 transactions selected')).toBeVisible();
    } else {
      const rows = account.transactionTableRow.filter({
        hasText: `Original ${suffix}`,
      });
      await expect(rows).toHaveCount(2);
      for (const row of await rows.all()) {
        await row.getByTestId('select').click();
      }
      await expect(account.selectButton).toHaveText('2 transactions');
    }

    const edit = async (field: 'Notes' | 'Cleared') => {
      if (mobile) {
        await page.getByRole('button', { name: 'Edit fields' }).click();
        await page.getByRole('button', { name: field, exact: true }).click();
      } else {
        await account.clickSelectAction(
          field === 'Notes' ? /^Notes\b/ : /^Cleared\b/,
        );
      }
    };
    const waitForBatch = () =>
      page.waitForResponse(
        response =>
          response.url().endsWith('/api/budget/transactions/batch') &&
          response.request().method() === 'POST',
      );
    const note = `Reviewed ${suffix}`;
    await edit('Notes');
    const notesSaved = waitForBatch();
    const input = page.getByRole('dialog').getByRole('textbox');
    await input.fill(note);
    await input.press('Enter');
    expect((await notesSaved).status()).toBe(200);
    const noted = before.map(row => ({ ...row, notes: note }));
    expect(await readPair()).toEqual(noted);

    const clearedSaved = waitForBatch();
    await edit('Cleared');
    expect((await clearedSaved).status()).toBe(200);
    const cleared = noted.map(row => ({ ...row, cleared: 1 }));
    expect(await readPair()).toEqual(cleared);

    if (mobile) {
      const undo = page.getByRole('button', { name: 'Undo', exact: true });
      await expect(undo).toHaveCount(1);
      await undo.click();
      await expect.poll(readPair).toEqual(noted);
    } else {
      await page.keyboard.press('ControlOrMeta+z');
      await expect.poll(readPair).toEqual(noted);
      await page.keyboard.press('ControlOrMeta+Shift+z');
      await expect.poll(readPair).toEqual(cleared);
    }
    await page.reload();
    await expect(page.getByText(note, { exact: true })).toHaveCount(2);

    const context = await browser.newContext({ baseURL, viewport });
    try {
      const reopened = await context.newPage();
      await reopened.goto('/d1/accounts');
      await reopened.getByLabel('Owner token').fill('development-token');
      await reopened.getByRole('button', { name: 'Sign in' }).click();
      await openRegister(reopened);
      await expect(reopened.getByText(note, { exact: true })).toHaveCount(2);
      expect(await readPair()).toEqual(mobile ? noted : cleared);
    } finally {
      await context.close();
    }
  });
}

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
    response.url().endsWith('/api/budget/transactions/batch'),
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

test('shows imported D1 schedules in the original React schedule list', async ({
  page,
  request,
}) => {
  test.skip(
    !astroUrl || process.env.ACTUAL_ASTRO_SCHEDULE_IMPORT_TEST !== '1',
    'Schedule fixture replaces the budget; use only with a disposable D1 database',
  );
  const headers = { Authorization: 'Bearer development-token' };
  const importId = randomUUID();
  const id = randomUUID();
  const rule = randomUUID();
  const name = `Imported schedule ${id}`;
  const nextDate = 20990120;
  const account = randomUUID();
  const postedId = randomUUID();
  const postedRule = randomUUID();
  const tables = {
    accounts: [
      {
        id: account,
        name: 'Schedule checking',
        accountId: null,
        balanceCurrent: null,
        balanceAvailable: null,
        balanceLimit: null,
        mask: null,
        officialName: null,
        type: null,
        subtype: null,
        bank: null,
        sortOrder: 0,
      },
    ],
    schedules: [
      { id, name, rule, completed: 0 },
      {
        id: postedId,
        name: 'One-time payment',
        rule: postedRule,
        completed: 0,
      },
    ],
    rules: [
      {
        id: rule,
        conditions: JSON.stringify([
          { field: 'date', op: 'is', value: '2099-01-20' },
          { field: 'amount', op: 'is', value: -1925 },
        ]),
        actions: '[]',
      },
      {
        id: postedRule,
        conditions: JSON.stringify([
          { field: 'date', op: 'is', value: '2099-01-20' },
          { field: 'account', op: 'is', value: account },
          { field: 'amount', op: 'is', value: -1925 },
        ]),
        actions: JSON.stringify([{ op: 'link-schedule', value: postedId }]),
      },
    ],
    schedules_next_date: [
      {
        id: randomUUID(),
        schedule_id: id,
        local_next_date: nextDate,
        base_next_date: nextDate,
        local_next_date_ts: 1,
        base_next_date_ts: 1,
      },
      {
        id: randomUUID(),
        schedule_id: postedId,
        local_next_date: nextDate,
        base_next_date: nextDate,
        local_next_date_ts: 1,
        base_next_date_ts: 1,
      },
    ],
  };
  for (const [table, rows] of Object.entries(tables)) {
    const staged = await request.post('/api/budget/import', {
      headers,
      data: { importId, table, rows, replace: table === 'accounts' },
    });
    expect(staged.ok(), await staged.text()).toBe(true);
  }
  const committed = await request.post('/api/budget/import/commit', {
    headers,
    data: { importId },
  });
  expect(committed.ok(), await committed.text()).toBe(true);
  await page.goto('/d1/schedules');
  await page.getByLabel('Owner token').fill('development-token');
  await page.getByRole('button', { name: 'Sign in' }).click();
  const createdScheduleId = randomUUID();
  const createdScheduleName = `D1 schedule ${createdScheduleId}`;
  const createSchedule = await request.patch('/api/budget/schedules', {
    headers,
    data: {
      id: createdScheduleId,
      name: createdScheduleName,
      conditions: [
        { field: 'date', op: 'is', value: '2099-01-21' },
        { field: 'account', op: 'is', value: account },
        { field: 'amount', op: 'is', value: -2500 },
      ],
    },
  });
  expect(createSchedule.ok(), await createSchedule.text()).toBe(true);
  const editSchedule = await request.patch('/api/budget/schedules', {
    headers,
    data: {
      id: createdScheduleId,
      name: `${createdScheduleName} edited`,
      conditions: [
        { field: 'date', op: 'is', value: '2099-01-21' },
        { field: 'account', op: 'is', value: account },
        { field: 'amount', op: 'is', value: -2600 },
      ],
    },
  });
  expect(editSchedule.ok(), await editSchedule.text()).toBe(true);
  await page.reload();
  await expect(
    page
      .getByTestId('row')
      .filter({ hasText: `${createdScheduleName} edited` }),
  ).toBeVisible();
  const row = page.getByTestId('row').filter({ hasText: name });
  await expect(row).toContainText('19.25');
  await expect(row).toContainText('01/20/2099');
  await row.getByRole('button', { name: 'Menu' }).click();
  await page.getByText('Complete', { exact: true }).click();
  await expect(row).not.toBeVisible();
  await page.reload();
  await page.getByText('Show completed schedules').click();
  await expect(row).toContainText('19.25');
  await row.getByRole('button', { name: 'Menu' }).click();
  await page.getByText('Delete', { exact: true }).click();
  await expect(row).not.toBeVisible();
  await page.reload();
  const payment = page
    .getByTestId('row')
    .filter({ hasText: 'One-time payment' });
  await payment.getByRole('button', { name: 'Menu' }).click();
  await page.getByText('Post transaction', { exact: true }).click();
  await expect(payment).not.toBeVisible();
  await page.goto(`/d1/accounts/${account}`);
  await expect(new AccountPage(page).accountBalance).toHaveText('-19.25');
  await page.reload();
  await expect(new AccountPage(page).transactionTableRow).toHaveCount(1);
});

test('skips, restarts and posts a recurring D1 schedule today', async ({
  page,
  request,
}) => {
  test.skip(!astroUrl, 'Use an isolated Astro SPA preview');
  const headers = { Authorization: 'Bearer development-token' };
  const name = `Skip test ${randomUUID()}`;
  const account = await request.post('/api/budget/accounts', {
    headers,
    data: { name, balance: 0, offBudget: false },
  });
  expect(account.status()).toBe(201);
  const { id } = await account.json();
  const schedule = await request.patch('/api/budget/schedules', {
    headers,
    data: {
      name,
      posts_transaction: true,
      conditions: [
        { field: 'account', op: 'is', value: id },
        { field: 'amount', op: 'is', value: -2500 },
        {
          field: 'date',
          op: 'is',
          value: { frequency: 'monthly', start: '2099-01-21' },
        },
      ],
    },
  });
  expect(schedule.status(), await schedule.text()).toBe(201);
  await page.goto('/d1/schedules');
  await page.getByLabel('Owner token').fill('development-token');
  await page.getByRole('button', { name: 'Sign in' }).click();
  const row = page.getByTestId('row').filter({ hasText: name });
  await expect(row).toContainText('01/21/2099');
  await row.getByRole('button', { name: 'Menu' }).click();
  await page.getByText('Skip next scheduled date', { exact: true }).click();
  await expect(row).toContainText('02/21/2099');
  await page.reload();
  await expect(row).toContainText('02/21/2099');
  const register = await request.get(
    `/api/budget/register?account=${id}&kind=count`,
    { headers },
  );
  expect(register.ok()).toBe(true);
  expect(await register.json()).toEqual({ data: 0 });
  await row.getByRole('button', { name: 'Menu' }).click();
  await page.getByText('Complete', { exact: true }).click();
  await expect(row).not.toBeVisible();
  await page.getByText('Show completed schedules').click();
  await row.getByRole('button', { name: 'Menu' }).click();
  await page.getByText('Restart', { exact: true }).click();
  await expect(row).toContainText('01/21/2099');
  await row.getByRole('button', { name: 'Menu' }).click();
  await page.getByText('Post transaction today', { exact: true }).click();
  await expect(row).toContainText('02/21/2099');
  const posted = await request.get(`/api/budget/register?account=${id}`, {
    headers,
  });
  expect(posted.ok()).toBe(true);
  expect((await posted.json()).data).toEqual([
    expect.objectContaining({
      amount: -2500,
      date: Number(new Date().toISOString().slice(0, 10).replaceAll('-', '')),
    }),
  ]);
});

test('opens a D1 saved report and displays only the selected category spending', async ({
  page,
  request,
}) => {
  test.skip(!astroUrl, 'Use an isolated Astro SPA preview');
  const headers = { Authorization: 'Bearer development-token' };
  const name = `Saved spending ${randomUUID()}`;
  const group = await request.post('/api/budget/categories', {
    headers,
    data: { operation: 'create', entity: 'group', name },
  });
  expect(group.status()).toBe(201);
  const category = await request.post('/api/budget/categories', {
    headers,
    data: {
      operation: 'create',
      entity: 'category',
      name,
      groupId: (await group.json()).id,
    },
  });
  expect(category.status()).toBe(201);
  const categoryId = (await category.json()).id;
  const report = await request.post('/api/budget/reports', {
    headers,
    data: {
      action: 'create',
      report: {
        name,
        graphType: 'TableGraph',
        mode: 'time',
        groupBy: 'Category',
        interval: 'Monthly',
        balanceType: 'Expense',
        startDate: '2026-09-01',
        endDate: '2026-09-30',
        isDateStatic: true,
        conditions: [
          { field: 'category', op: 'oneOf', type: 'id', value: [categoryId] },
        ],
      },
    },
  });
  expect(report.status()).toBe(201);
  const account = await request.post('/api/budget/accounts', {
    headers,
    data: { name, balance: 0, offBudget: false },
  });
  expect(account.status()).toBe(201);
  const accountId = (await account.json()).id;
  await page.goto('/d1/reports');
  await page.getByLabel('Owner token').fill('development-token');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL('**/net-worth');
  const write = await page.request.post('/api/budget/transactions/batch', {
    headers: { Origin: new URL(page.url()).origin },
    data: {
      added: [
        {
          id: randomUUID(),
          date: 20260915,
          accountId,
          categoryId,
          amount: -6143,
        },
        { id: randomUUID(), date: 20260915, accountId, amount: -9901 },
      ],
    },
  });
  expect(write.status(), await write.text()).toBe(200);
  await page
    .getByRole('button', { name: 'Saved reports', exact: true })
    .click();
  await page.getByRole('link', { name, exact: true }).click();
  const table = page.locator('#custom-report-content #list');
  await expect(table.getByText(/61\.43/).first()).toBeVisible();
  await expect(table.getByText(/99\.01/)).toHaveCount(0);
});

test('renders monthly Cash Flow through the optional SQLite worker', async ({
  page,
}) => {
  test.skip(!astroUrl, 'Use an isolated Astro SPA preview');
  // Keep the date picker and rendering real; give the report known daily
  // buckets and disable the monthly fallback so it cannot mask a worker failure.
  await page.route('**/api/budget/report-cash-flow?**', route => {
    const params = new URL(route.request().url()).searchParams;
    if (params.get('unit') === 'month') {
      return route.abort();
    }
    const start = params.get('start') ?? '';
    const end = params.get('end') ?? '';
    const sixMonths = start.slice(0, 7) !== end.slice(0, 7);
    return route.fulfill({
      json: {
        data: [
          0,
          sixMonths
            ? [
                { date: start, amount: 2000, isTransfer: null },
                {
                  date: start.slice(0, 7) + '-02',
                  amount: 4143,
                  isTransfer: null,
                },
              ]
            : [],
          [],
        ],
      },
    });
  });
  await page.goto('/d1/reports/cash-flow?cashFlowSqlite=1');
  await page.getByLabel('Owner token').fill('development-token');
  await page.getByRole('button', { name: 'Sign in' }).click();
  const income = page.getByTestId('cash-flow-income');
  await expect(income).toHaveText('0.00');
  const wasm = page.waitForResponse(response =>
    /\/wa-sqlite-[^/]+\.wasm$/.test(response.url()),
  );
  await page.getByRole('button', { name: /\w{3} \d{4} – \w{3} \d{4}/ }).click();
  await page.getByText('6 months', { exact: true }).click();
  await page.keyboard.press('Escape');
  expect((await wasm).ok()).toBe(true);
  await expect(income).toHaveText('61.43');
});

test('lists accounts from the OPFS replica after the data API disconnects', async ({
  page,
  context,
}) => {
  test.skip(!astroUrl, 'Use an isolated Astro SPA preview');
  const url = '/d1/budget?localFirstBudget=1';
  await page.goto(url);
  await page.getByLabel('Owner token').fill('development-token');
  await page.getByRole('button', { name: 'Sign in' }).click();
  const name = `Replica ${randomUUID()}`;
  await new Navigation(page).createAccount({
    name,
    balance: 0,
    offBudget: false,
  });
  await expect(
    page.getByRole('link', { name: new RegExp(name) }),
  ).toBeVisible();

  await context.route('**/api/budget/replica**', route => route.abort());
  await context.route('**/api/budget/register?kind=accounts', route =>
    route.abort(),
  );
  const second = await context.newPage();
  await second.goto(url);
  await expect(
    second.getByRole('link', { name: new RegExp(name) }),
  ).toBeVisible();
});

test('hands an offline budget note to another tab and retries a lost acknowledgement', async ({
  page,
  context,
}) => {
  test.skip(!astroUrl, 'Use an isolated Astro SPA preview');
  const url = '/d1/budget?localFirstNotes=1';
  const syncRoute = '**/api/budget/sync-note**';
  const note = `Offline note ${randomUUID()}`;
  const openNote = async (tab: typeof page) => {
    await new BudgetPage(tab).budgetSummary
      .getByRole('button', { name: 'View notes' })
      .first()
      .press('Enter');
    return tab.getByPlaceholder('Notes (markdown supported)');
  };

  let mode: 'online' | 'offline' | 'lose-ack' = 'online';
  const attempts: Array<{ operationId: string; id: string; note: string }> = [];
  let lostRevision: number | undefined;
  let retriedRevision: number | undefined;
  await context.route(syncRoute, async route => {
    if (route.request().method() === 'POST') {
      const body = route.request().postDataJSON() as (typeof attempts)[number];
      attempts.push(body);
      if (mode === 'lose-ack') {
        const response = await route.fetch();
        if (response.ok()) lostRevision = (await response.json()).revision;
        await route.abort();
        return;
      }
      if (mode === 'online') {
        const response = await route.fetch();
        if (response.ok()) retriedRevision = (await response.json()).revision;
        await route.fulfill({ response });
        return;
      }
    }
    if (mode === 'offline') await route.abort();
    else await route.continue();
  });

  const primed = page.waitForResponse(
    response =>
      response.url().includes('/api/budget/sync-note?id=budget-') &&
      response.ok(),
  );
  await page.goto(url);
  await page.getByLabel('Owner token').fill('development-token');
  await page.getByRole('button', { name: 'Sign in' }).click();
  const editor = await openNote(page);
  const initial = await primed;
  const { note: initialNote } = await initial.json();
  await expect(editor).toHaveValue(initialNote ?? '');
  mode = 'offline';
  await editor.fill(note);
  await editor.press('Escape');
  await expect.poll(() => attempts.length).toBeGreaterThan(0);
  await page.close();

  const second = await context.newPage();
  await second.goto(url);
  await expect(await openNote(second)).toHaveValue(note);
  mode = 'lose-ack';
  await second.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect.poll(() => lostRevision).toBeDefined();

  mode = 'online';
  await second.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect.poll(() => retriedRevision).toBe(lostRevision);
  expect(new Set(attempts.map(attempt => attempt.operationId)).size).toBe(1);
  const state = await second.request.get(
    `/api/budget/sync-note?${new URLSearchParams({ id: attempts[0].id })}`,
  );
  expect(state.ok()).toBe(true);
  await expect(state.json()).resolves.toEqual({ note, revision: lostRevision });

  // The local draft must survive a real D1 conflict, without replacing the
  // remote edit made while the note API was unreachable in the browser.
  await second.reload();
  const nextEditor = await openNote(second);
  await expect(nextEditor).toHaveValue(note);
  mode = 'offline';
  const noteId = attempts[0].id;
  const staleDraft = `Conflicting draft ${randomUUID()}`;
  const attemptsBeforeDraft = attempts.length;
  await nextEditor.fill(staleDraft);
  await nextEditor.press('Escape');
  await expect.poll(() => attempts.length).toBeGreaterThan(attemptsBeforeDraft);
  const newer = await second.request.put('/api/budget/notes', {
    headers: { Authorization: 'Bearer development-token' },
    data: { id: noteId, note: 'Server edit' },
  });
  expect(newer.status()).toBe(200);

  mode = 'online';
  const conflict = second.waitForResponse(
    response =>
      response.url().endsWith('/api/budget/sync-note') &&
      response.status() === 409,
  );
  await second.evaluate(() => window.dispatchEvent(new Event('online')));
  await conflict;
  await second.reload();
  await expect(await openNote(second)).toHaveValue(staleDraft);
  const remote = await second.request.get(
    `/api/budget/sync-note?${new URLSearchParams({ id: noteId })}`,
  );
  await expect(remote.json()).resolves.toMatchObject({ note: 'Server edit' });
});

test('shows the D1 account balances in the original Net Worth report', async ({
  page,
}) => {
  test.skip(
    !astroUrl,
    'Set ACTUAL_ASTRO_SPA_TEST_URL to an isolated Astro SPA preview',
  );
  await page.goto('/d1/reports');
  await page.getByLabel('Owner token').fill('development-token');
  await page.getByRole('button', { name: 'Sign in' }).click();
  const total = page.getByTestId('net-worth-total');
  await expect(total).toBeVisible();
  const number = (value: string) => Number(value.replace(/[^\d.-]/g, ''));
  const before = number(await total.innerText());
  await page.getByRole('button', { name: 'Cash Flow', exact: true }).click();
  const cashFlowIncome = page.getByTestId('cash-flow-income');
  await expect(cashFlowIncome).toBeVisible();
  const incomeBefore = number(await cashFlowIncome.innerText());
  const account = await new Navigation(page).createAccount({
    name: `Net Worth ${randomUUID()}`,
    balance: 0,
    offBudget: false,
  });
  await account.createSingleTransaction({
    credit: '73.42',
    notes: 'Report income',
  });
  await expect(account.accountBalance).toHaveText('73.42');
  await page.goto('/d1/reports');
  await expect(page).toHaveURL(/\/d1\/reports\/net-worth$/);
  await expect
    .poll(async () => Number((await total.innerText()).replace(/[^\d.-]/g, '')))
    .toBeCloseTo(before + 73.42);
  await page.getByRole('button', { name: 'Cash Flow', exact: true }).click();
  await expect
    .poll(async () => number(await cashFlowIncome.innerText()))
    .toBeCloseTo(incomeBefore + 73.42);
});

test('imports a category note and saves structured budget automations', async ({
  page,
  request,
}) => {
  test.skip(!astroUrl, 'Use an isolated Astro SPA preview');
  const headers = { Authorization: 'Bearer development-token' };
  const name = `Trip ${randomUUID()}`;
  const group = await request.post('/api/budget/categories', {
    headers,
    data: { entity: 'group', operation: 'create', name: 'Automation test' },
  });
  expect(group.status()).toBe(201);
  const category = await request.post('/api/budget/categories', {
    headers,
    data: {
      entity: 'category',
      operation: 'create',
      name,
      groupId: (await group.json()).id,
    },
  });
  expect(category.status()).toBe(201);
  const { id } = await category.json();
  const note = '#goal 600\n#cleanup sink 2';
  expect(
    (
      await request.put('/api/budget/notes', { headers, data: { id, note } })
    ).ok(),
  ).toBe(true);

  await page.goto('/d1/budget');
  await page.getByLabel('Owner token').fill('development-token');
  await page.getByRole('button', { name: 'Sign in' }).click();
  const row = new BudgetPage(page).budgetTable
    .getByTestId('row')
    .filter({ hasText: name });
  await row.hover();
  await row
    .getByRole('button', { name: 'Change category automations' })
    .click();
  const importButton = page.getByRole('button', {
    name: 'Import automations from note',
  });
  await importButton.click();
  await expect(importButton).not.toBeVisible();
  const saved = page.waitForResponse(
    response =>
      response.url().endsWith('/api/budget/automations') &&
      response.request().postDataJSON()?.action === 'save',
  );
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  expect((await saved).status()).toBe(204);
  const stored = await request.get(
    `/api/budget/automations?${new URLSearchParams({ id })}`,
    { headers },
  );
  await expect(stored.json()).resolves.toMatchObject({
    data: {
      imported: true,
      templates: [{ type: 'goal', amount: 600 }],
      cleanup: [{ role: 'sink', weight: 2 }],
    },
  });
  await expect(
    (
      await request.get(`/api/budget/notes?${new URLSearchParams({ id })}`, {
        headers,
      })
    ).json(),
  ).resolves.toMatchObject({ note: { note } });

  // The note is now an import source only. Reopening the editor must load
  // the saved definitions even if the note still contains legacy directives.
  const changedNote = await request.put('/api/budget/notes', {
    headers,
    data: { id, note: '#goal 999' },
  });
  expect(changedNote.ok()).toBe(true);
  await page.reload();
  await row.hover();
  await row
    .getByRole('button', { name: 'Change category automations' })
    .click();
  const resaved = page.waitForResponse(
    response =>
      response.url().endsWith('/api/budget/automations') &&
      response.request().postDataJSON()?.action === 'save',
  );
  const save = page.getByRole('button', { name: 'Save', exact: true });
  await expect(save).toBeVisible();
  await expect(importButton).toHaveCount(0);
  await save.click();
  const savedAgain = await resaved;
  expect(savedAgain.status()).toBe(204);
  expect(savedAgain.request().postDataJSON()).toMatchObject({
    entries: [
      {
        id,
        templates: [{ type: 'goal', amount: 600 }],
        cleanup: [{ role: 'sink', weight: 2 }],
      },
    ],
  });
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

  const account = await request.post('/api/budget/accounts', {
    headers,
    data: { name: `Spending ${randomUUID()}`, balance: 0, offBudget: false },
  });
  expect(account.status()).toBe(201);
  const { id: accountId } = await account.json();
  const date = Number(month.replace('-', '') + '02');
  const origin = new URL(page.url()).origin;
  const spending = await page.request.post('/api/budget/transactions/batch', {
    headers: { Origin: origin },
    data: {
      added: [
        {
          id: randomUUID(),
          accountId,
          categoryId: id,
          amount: -5000,
          date,
          notes: 'This month spending',
        },
        {
          id: randomUUID(),
          accountId,
          categoryId: id,
          amount: -100,
          date: 19000101,
          notes: 'Other month spending',
        },
        {
          id: randomUUID(),
          accountId,
          amount: -200,
          date,
          notes: `Needs a category ${accountId}`,
        },
      ],
    },
  });
  expect(spending.status(), await spending.text()).toBe(200);
  await page.reload();
  const overspent = row.getByTestId('balance').first();
  await expect(overspent).toHaveText(/^-7\.63$/);
  await row.getByTestId('category-month-spent').first().click();
  await expect(page).toHaveURL(/\/d1\/accounts$/);
  await expect(
    page.getByText('This month spending', { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText('Other month spending', { exact: true }),
  ).toHaveCount(0);
  await page.goto('/d1/categories/uncategorized');
  await expect(
    page.getByText(`Needs a category ${accountId}`, { exact: true }),
  ).toBeVisible();
  await page.goto('/d1/budget');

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
