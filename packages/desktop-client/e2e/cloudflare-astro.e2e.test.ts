import { randomUUID } from 'node:crypto';

import { expect, test } from '@playwright/test';

const astroUrl = process.env.ACTUAL_ASTRO_TEST_URL;

test('persists an account and its opening balance across fresh browsers', async ({
  browser,
}) => {
  test.skip(
    !astroUrl,
    'Set ACTUAL_ASTRO_TEST_URL to an isolated local D1 ledger',
  );
  if (!astroUrl) return;

  const accountName = `Opening balance test ${randomUUID()}`;
  const options = { baseURL: astroUrl, javaScriptEnabled: false };
  const writer = await browser.newContext(options);
  const reader = await browser.newContext(options);
  try {
    const first = await writer.newPage();
    await first.goto('/accounts');
    await first.getByLabel('Owner token').fill('development-token');
    await first.getByRole('button', { name: 'Sign in' }).click();
    await first.getByText('Add account', { exact: true }).click();
    await first.getByLabel('Account name').fill(accountName);
    await first.getByLabel('Opening balance').fill('25.37');
    await first.getByRole('button', { name: 'Create account' }).click();
    await expect(
      first.getByRole('heading', { name: accountName }),
    ).toBeVisible();

    const notes = `Register payment ${accountName}`;
    await first.getByRole('link', { name: 'Add New' }).click();
    await first.getByLabel('Notes').fill(notes);
    await first.getByLabel('Payment').fill('5.12');
    await first.getByRole('checkbox', { name: 'Cleared', exact: true }).check();
    await first.getByRole('button', { name: 'Save transaction' }).click();
    await expect(
      first.getByRole('row', { name: new RegExp(notes) }),
    ).toBeVisible();

    const original = first.getByRole('row', { name: new RegExp(notes) });
    await original.getByRole('link', { name: /Edit transaction on/ }).click();
    const editor = first.getByRole('form', { name: 'Edit transaction' });
    await editor.getByLabel('Payment').fill('6.40');
    await editor.getByLabel('Deposit').fill('2.00');
    await editor.getByRole('button', { name: 'Save changes' }).click();
    await expect(editor.getByRole('alert')).toContainText('not both');
    await editor.getByLabel('Deposit').fill('');
    await editor.getByRole('button', { name: 'Save changes' }).click();
    await expect(original.getByRole('cell', { name: '6.40' })).toBeVisible();
    await original.getByRole('button', { name: 'Mark as uncleared' }).click();
    await expect(
      original.getByRole('button', { name: 'Mark as cleared' }),
    ).toBeVisible();

    const second = await reader.newPage();
    await second.goto('/');
    await expect(
      second.getByRole('link', { name: new RegExp(accountName) }),
    ).toHaveCount(0);
    await second.getByLabel('Owner token').fill('development-token');
    await second.getByRole('button', { name: 'Sign in' }).click();
    await second.getByRole('link', { name: new RegExp(accountName) }).click();
    const opening = second
      .getByRole('row')
      .filter({ hasText: 'Starting Balance' });
    await expect(opening.getByRole('cell', { name: '25.37' })).toBeVisible();
    const payment = second.getByRole('row', { name: new RegExp(notes) });
    await expect(payment.getByRole('cell', { name: '6.40' })).toBeVisible();
    await expect(
      payment.getByRole('button', { name: 'Mark as cleared' }),
    ).toBeVisible();
    await expect(
      opening.getByRole('link', { name: /Edit transaction/ }),
    ).toHaveCount(0);

    await second.getByLabel('Search transactions').fill(notes);
    await second.getByRole('button', { name: 'Search' }).click();
    await expect(opening).toHaveCount(0);
    await second.reload();
    await expect(payment).toBeVisible();
  } finally {
    await Promise.all([writer.close(), reader.close()]);
  }
});

test('keeps the mobile tracking budget first with all amount columns visible', async ({
  page,
}) => {
  test.skip(
    !astroUrl,
    'Set ACTUAL_ASTRO_TEST_URL to an isolated local D1 ledger',
  );
  if (!astroUrl) return;

  const token = 'development-token';
  const preferencesUrl = new URL('/api/budget/preferences', astroUrl).href;
  const headers = { Authorization: `Bearer ${token}` };
  const original = (await (
    await page.request.get(preferencesUrl, { headers })
  ).json()) as { budgetType?: string };
  try {
    expect(
      (
        await page.request.put(preferencesUrl, {
          headers,
          data: { id: 'budgetType', value: 'tracking' },
        })
      ).status(),
    ).toBe(204);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(new URL('/budget', astroUrl).href);
    await page.getByLabel('Owner token').fill(token);
    await page.getByRole('button', { name: 'Sign in' }).click();

    const budget = page.locator('main.budget-workspace');
    const sidebar = page.locator('.sidebar');
    const table = page.getByRole('table', { name: 'Budget categories' });
    await expect(table).toBeVisible();
    const budgetBox = await budget.boundingBox();
    const sidebarBox = await sidebar.boundingBox();
    expect(budgetBox).not.toBeNull();
    expect(sidebarBox).not.toBeNull();
    expect(budgetBox?.y ?? 0).toBeLessThan(sidebarBox?.y ?? 0);

    const scroller = page.locator('.table-scroll');
    const metrics = await scroller.evaluate(element => ({
      scrollWidth: element.scrollWidth,
      clientWidth: element.clientWidth,
    }));
    expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.clientWidth);
    for (const label of ['Budgeted', 'Spent', 'Balance']) {
      const heading = table
        .locator('thead tr')
        .first()
        .getByRole('columnheader', { name: new RegExp(`^${label}`) });
      await expect(heading).toBeInViewport();
      const box = await heading.boundingBox();
      expect(box?.x ?? -1).toBeGreaterThanOrEqual(0);
      expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(390);
    }
  } finally {
    await page.request.put(preferencesUrl, {
      headers,
      data: {
        id: 'budgetType',
        value: original.budgetType === 'tracking' ? 'tracking' : 'envelope',
      },
    });
  }
});

test('places the desktop tracking budget summary above the grid', async ({
  page,
}) => {
  test.skip(
    !astroUrl,
    'Set ACTUAL_ASTRO_TEST_URL to an isolated local D1 ledger',
  );
  if (!astroUrl) return;

  const token = 'development-token';
  const preferencesUrl = new URL('/api/budget/preferences', astroUrl).href;
  const headers = { Authorization: `Bearer ${token}` };
  const original = (await (
    await page.request.get(preferencesUrl, { headers })
  ).json()) as { budgetType?: string };
  try {
    expect(
      (
        await page.request.put(preferencesUrl, {
          headers,
          data: { id: 'budgetType', value: 'tracking' },
        })
      ).status(),
    ).toBe(204);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(new URL('/budget', astroUrl).href);
    await page.getByLabel('Owner token').fill(token);
    await page.getByRole('button', { name: 'Sign in' }).click();

    const summary = page.locator('main.budget-workspace .budget-summary');
    const table = page.getByRole('table', { name: 'Budget categories' });
    await expect(summary).toBeVisible();
    await expect(summary).toContainText('Income');
    await expect(summary).toContainText('Expenses');
    await expect(summary).toContainText('Projected savings:');
    await expect(summary.locator('.budget-progress')).toHaveCount(2);
    await expect(table.locator('.budget-summary')).toHaveCount(0);
    const months = page.getByRole('navigation', { name: 'Budget months' });
    await expect(months.getByRole('link', { name: 'Today' })).toBeVisible();
    await expect(
      months.getByRole('link', { name: 'Previous month' }),
    ).toBeVisible();
    await expect(
      months.getByRole('link', { name: 'Next month' }),
    ).toBeVisible();
    await expect(months.locator('.budget-month.selected')).not.toHaveCount(0);

    const summaryBox = await summary.boundingBox();
    const tableBox = await table.boundingBox();
    expect(summaryBox).not.toBeNull();
    expect(tableBox).not.toBeNull();
    expect(summaryBox?.y ?? 0).toBeLessThanOrEqual(tableBox?.y ?? 0);
    expect(summaryBox?.x ?? 0).toBeGreaterThan(tableBox?.x ?? 0);
    expect((summaryBox?.x ?? 0) + (summaryBox?.width ?? 0)).toBeLessThanOrEqual(
      (tableBox?.x ?? 0) + (tableBox?.width ?? 0),
    );
  } finally {
    await page.request.put(preferencesUrl, {
      headers,
      data: {
        id: 'budgetType',
        value: original.budgetType === 'tracking' ? 'tracking' : 'envelope',
      },
    });
  }
});

test('navigates the register by keyboard and bulk clears only editable rows', async ({
  page,
}) => {
  test.skip(
    !astroUrl,
    'Set ACTUAL_ASTRO_TEST_URL to an isolated local D1 ledger',
  );
  if (!astroUrl) return;

  await page.goto(new URL('/accounts', astroUrl).href);
  await page.getByLabel('Owner token').fill('development-token');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByText('Add account', { exact: true }).click();
  await page.getByLabel('Account name').fill(`Keyboard ${randomUUID()}`);
  await page.getByLabel('Opening balance').fill('25.00');
  await page.getByRole('button', { name: 'Create account' }).click();
  for (const [notes, date] of [
    ['Coffee', '2025-01-01'],
    ['Groceries', '2025-01-02'],
  ]) {
    await page.getByRole('link', { name: 'Add New' }).click();
    await page.getByLabel('Date', { exact: true }).fill(date);
    await page.getByLabel('Notes').fill(notes);
    await page.getByLabel('Payment').fill('2.00');
    await page.getByRole('button', { name: 'Save transaction' }).click();
    await expect(
      page.getByRole('row').filter({ hasText: notes }),
    ).toBeVisible();
  }

  const table = page.getByRole('table', { name: 'Transactions' });
  const editable = table
    .getByRole('row')
    .filter({ has: page.getByRole('link', { name: /Edit transaction on/ }) });
  const firstDate = editable.first().getByRole('cell').nth(1);
  await firstDate.focus();
  await page.keyboard.press('ArrowDown');
  await expect(editable.last().getByRole('cell').nth(1)).toBeFocused();
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('Space');
  await expect(editable.last().getByRole('checkbox')).toBeChecked();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Enter');
  const editor = page.getByRole('form', { name: 'Edit transaction' });
  await expect(editor.getByLabel('Date')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(editor).toHaveCount(0);

  await page
    .getByRole('checkbox', {
      name: 'Select editable transactions on this page',
    })
    .check();
  await expect(page.getByText('2 selected')).toBeVisible();
  await expect(
    table
      .getByRole('row')
      .filter({ hasText: 'Starting Balance' })
      .getByRole('checkbox', { name: 'Protected transaction' }),
  ).toBeDisabled();

  const bulk = page.locator('#register-selection');
  await bulk.evaluate(form => {
    const stale = document.createElement('input');
    stale.type = 'hidden';
    stale.name = 'id';
    stale.value = 'stale-transaction';
    form.append(stale);
  });
  await page.getByRole('button', { name: 'Mark selected as cleared' }).click();
  await expect(page.getByRole('alert')).toContainText('No changes were made');
  await expect(
    editable.getByRole('button', { name: 'Mark as cleared' }),
  ).toHaveCount(2);

  await page
    .getByRole('checkbox', {
      name: 'Select editable transactions on this page',
    })
    .check();
  await page.getByRole('button', { name: 'Mark selected as cleared' }).click();
  await expect(
    editable.getByRole('button', { name: 'Mark as uncleared' }),
  ).toHaveCount(2);
  await page.reload();
  await expect(
    editable.getByRole('button', { name: 'Mark as uncleared' }),
  ).toHaveCount(2);
});
