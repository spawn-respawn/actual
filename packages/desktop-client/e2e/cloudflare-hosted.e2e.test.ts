import { expect, test } from '@playwright/test';

const hostedUrl = process.env.E2E_START_URL;
const token = process.env.CLOUDFLARE_E2E_TOKEN;

test.describe('Cloudflare hosted MVP', () => {
  test.skip(
    !hostedUrl || !token,
    'Set E2E_START_URL and CLOUDFLARE_E2E_TOKEN to run against a Cloudflare-backed frontend',
  );

  test('loads the hosted budget and exposes discovery and snapshot APIs', async ({
    page,
  }) => {
    await page.addInitScript(value => {
      localStorage.setItem('actual-cloudflare-token', value);
    }, token as string);
    await page.goto('/');
    await expect(page.getByTestId('budget-table')).toBeVisible();

    const result = await page.evaluate(async () => {
      const headers = {
        Authorization:
          'Bearer ' + localStorage.getItem('actual-cloudflare-token'),
      };
      const health = await fetch('/health', { cache: 'no-store' });
      const files = await fetch('/list-user-files', { headers });
      const snapshot = await fetch('/budget/snapshot', { headers });
      return {
        health: {
          status: health.status,
          cloudflare: health.headers.get('X-Actual-Cloudflare'),
        },
        files: { status: files.status, body: await files.json() },
        snapshot: { status: snapshot.status, body: await snapshot.json() },
      };
    });

    expect(result.health).toEqual({ status: 200, cloudflare: 'true' });
    expect(result.files.status).toBe(200);
    expect(result.files.body.data).toHaveLength(1);
    expect(result.snapshot.status).toBe(200);
    expect(result.snapshot.body).toEqual(
      expect.objectContaining({
        accounts: expect.any(Array),
        transactions: expect.any(Array),
      }),
    );

    await page.reload();
    await expect(page.getByTestId('budget-table')).toBeVisible();
  });
});
