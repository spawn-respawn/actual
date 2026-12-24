// oxlint-disable no-restricted-imports --fix me
import { ConfigurationPage } from '@actual-app/web/e2e/page-models/configuration-page';
import { expect } from '@playwright/test';

import { test } from './fixtures';

test.describe('Cloudflare hosted configuration fallback', () => {
  test('offers external server configuration and falls back to local mode', async ({
    electronPage,
  }) => {
    const configurationPage = new ConfigurationPage(electronPage);
    await electronPage
      .getByRole('button', { name: 'Connect to a sync server' })
      .click();
    await expect(
      electronPage.getByRole('heading', { name: 'Configure your server' }),
    ).toBeVisible();
    await electronPage
      .getByRole('button', { name: 'Use an external server' })
      .click();
    await expect(
      electronPage.getByRole('heading', { name: 'Connect to a server' }),
    ).toBeVisible();
    await expect(
      electronPage.getByPlaceholder('https://example.com'),
    ).toBeVisible();
    await electronPage
      .getByRole('button', { name: "Don't use a server" })
      .click();
    await expect(
      electronPage.getByRole('button', { name: 'Start budgeting' }),
    ).toBeVisible();
    await configurationPage.createTestFile();
  });
});
