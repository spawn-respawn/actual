import { describe, expect, it } from 'vitest';

import { createHostedApiClient } from '../src/contracts/hosted-client';

describe('hosted API client contracts', () => {
  it('decodes typed responses through the shared schemas', async () => {
    const calls: string[] = [];
    const client = createHostedApiClient(async (path, options) => {
      calls.push(`${options?.method ?? 'GET'} ${path}`);
      if (path === 'register?kind=accounts') {
        return Response.json({
          data: [
            {
              id: 'account-1',
              name: 'Checking',
              offbudget: 0,
              closed: 0,
              sort_order: 1,
              last_reconciled: null,
            },
          ],
        });
      }
      if (path === 'notes?id=note-1') {
        return Response.json({ note: { id: 'note-1', note: 'Saved' } });
      }
      if (path === 'categories') {
        return Response.json({ data: true });
      }
      throw new Error(`Unexpected request ${path}`);
    });

    await expect(client.getAccounts()).resolves.toEqual([
      {
        id: 'account-1',
        name: 'Checking',
        offbudget: 0,
        closed: 0,
        sort_order: 1,
        last_reconciled: null,
      },
    ]);
    await expect(client.getNote('note-1')).resolves.toEqual({
      id: 'note-1',
      note: 'Saved',
    });
    await expect(client.mustCategoryTransfer('category-1')).resolves.toBe(true);
    expect(calls).toEqual([
      'GET register?kind=accounts',
      'GET notes?id=note-1',
      'POST categories',
    ]);
  });

  it('rejects responses that do not match the contract', async () => {
    const client = createHostedApiClient(async () =>
      Response.json({ data: [{ id: 'account-1' }] }),
    );
    await expect(client.getAccounts()).rejects.toThrow();
  });
});
