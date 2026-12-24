import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  hasHostedCloudflareBudget,
  isCloudflareHealthResponse,
  mutationTablesFor,
  normalizeEntityChanges,
  normalizeTransactionChanges,
  resetCloudflareImportStateForTests,
  syncMutation,
} from './cloudflare-import';

const storage = new Map<string, string>();

beforeEach(() => {
  storage.clear();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, String(value)),
    removeItem: (key: string) => storage.delete(key),
    clear: () => storage.clear(),
  });
  vi.restoreAllMocks();
});

describe('isCloudflareHealthResponse', () => {
  it('accepts a healthy Cloudflare response with the platform marker', () => {
    const response = new Response(JSON.stringify({ status: 'ok' }), {
      headers: {
        'Content-Type': 'application/json',
        'X-Actual-Cloudflare': 'true',
      },
    });

    expect(isCloudflareHealthResponse(response)).toBe(true);
  });

  it('rejects a normal server JSON health response', () => {
    const response = new Response(JSON.stringify({ status: 'UP' }), {
      headers: { 'Content-Type': 'application/json' },
    });

    expect(isCloudflareHealthResponse(response)).toBe(false);
  });
});

describe('hasHostedCloudflareBudget', () => {
  it('prompts for a token and checks the hosted snapshot', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ status: 'ok' }), {
          headers: { 'X-Actual-Cloudflare': 'true' },
        }),
      )
      .mockResolvedValueOnce(new Response('{}'));
    vi.stubGlobal('fetch', fetchMock);

    await expect(hasHostedCloudflareBudget(() => 'hosted-token')).resolves.toBe(
      true,
    );
    expect(localStorage.getItem('actual-cloudflare-token')).toBe(
      'hosted-token',
    );
    expect(fetchMock).toHaveBeenLastCalledWith('/budget/snapshot', {
      headers: { Authorization: 'Bearer hosted-token' },
      cache: 'no-store',
    });
  });
});

describe('mutationTablesFor', () => {
  it('maps persisted mutation families to the affected budget tables', () => {
    expect(mutationTablesFor('account-unlink')).toEqual(['accounts']);
    expect(mutationTablesFor('account-group-create')).toEqual([
      'account_groups',
    ]);
    expect(mutationTablesFor('notes-save')).toEqual(['notes']);
    expect(mutationTablesFor('budget/set-zero')).toEqual([
      'zero_budgets',
      'reflect_budgets',
      'zero_budget_months',
      'categories',
    ]);
    expect(mutationTablesFor('rule-update')).toEqual(['rules']);
    expect(mutationTablesFor('rule-apply-actions')).toEqual([
      'rules',
      'transactions',
    ]);
    expect(mutationTablesFor('filter-update')).toEqual(['transaction_filters']);
    expect(mutationTablesFor('report/create')).toEqual(['custom_reports']);
    expect(mutationTablesFor('dashboard-update')).toEqual([
      'dashboard_pages',
      'dashboard',
    ]);
    expect(mutationTablesFor('schedule/update')).toEqual([
      'schedules',
      'schedules_next_date',
      'schedules_json_paths',
      'rules',
    ]);
    expect(mutationTablesFor('schedule/post-transaction')).toEqual([
      'schedules',
      'schedules_next_date',
      'schedules_json_paths',
      'rules',
      'transactions',
    ]);
    expect(mutationTablesFor('tags-rename')).toEqual(['tags', 'transactions']);
    expect(mutationTablesFor('preferences/save')).toEqual(['preferences']);
    expect(mutationTablesFor('payee-location-create')).toEqual([
      'payee_locations',
    ]);
    expect(mutationTablesFor('transaction-move')).toEqual(['transactions']);
    expect(mutationTablesFor('unknown-command')).toBeNull();
  });
});

describe('direct mutation mappings', () => {
  it('normalizes transaction mutation handlers', () => {
    expect(
      normalizeTransactionChanges('transaction-add', {
        id: 'txn-1',
        acct: 'account-1',
        amount: -250,
        date: '2026-09-03',
      }),
    ).toEqual({
      added: [
        expect.objectContaining({
          id: 'txn-1',
          accountId: 'account-1',
          amount: -250,
          date: 20260903,
        }),
      ],
    });
    expect(
      normalizeTransactionChanges('transaction-update', {
        id: 'txn-1',
        amount: -300,
      }),
    ).toEqual({
      updated: [expect.objectContaining({ id: 'txn-1', amount: -300 })],
    });
    expect(
      normalizeTransactionChanges('transaction-delete', { id: 'txn-1' }),
    ).toEqual({
      deleted: [{ id: 'txn-1' }],
    });
    expect(
      normalizeTransactionChanges('transactions-batch-update', {
        added: [{ id: 'txn-2', amount: 100 }],
        updated: [{ id: 'txn-1', notes: 'updated' }],
        deleted: [{ id: 'txn-3' }],
      }),
    ).toEqual({
      added: [expect.objectContaining({ id: 'txn-2', amount: 100 })],
      updated: [expect.objectContaining({ id: 'txn-1', notes: 'updated' })],
      deleted: [{ id: 'txn-3' }],
    });
  });

  it('normalizes account, category, and payee entity handlers', () => {
    expect(
      normalizeEntityChanges(
        'account-create',
        { name: 'Checking', offBudget: true },
        'account-1',
      ),
    ).toEqual({
      accounts: {
        added: [
          expect.objectContaining({
            id: 'account-1',
            name: 'Checking',
            offbudget: true,
          }),
        ],
      },
    });
    expect(
      normalizeEntityChanges(
        'account-update',
        { id: 'account-1', name: 'Renamed' },
        null,
      ),
    ).toEqual({
      accounts: {
        updated: [
          expect.objectContaining({ id: 'account-1', name: 'Renamed' }),
        ],
      },
    });
    expect(
      normalizeEntityChanges(
        'account-close',
        { id: 'account-1', transferAccountId: 'account-2' },
        null,
      ),
    ).toEqual({
      accountCloses: [
        {
          id: 'account-1',
          transferAccountId: 'account-2',
          categoryId: undefined,
          forced: false,
        },
      ],
    });
    expect(
      normalizeEntityChanges('account-reopen', { id: 'account-1' }, null),
    ).toEqual({ accounts: { updated: [{ id: 'account-1', closed: false }] } });
    expect(
      normalizeEntityChanges(
        'account-move',
        { id: 'account-1', targetId: 'account-2' },
        null,
      ),
    ).toEqual({ accountMoves: [{ id: 'account-1', targetId: 'account-2' }] });
    expect(
      normalizeEntityChanges(
        'category-create',
        { name: 'Food', isIncome: false, groupId: 'group-1' },
        'category-1',
      ),
    ).toEqual({
      categories: {
        added: [
          expect.objectContaining({
            id: 'category-1',
            name: 'Food',
            categoryGroupId: 'group-1',
          }),
        ],
      },
    });
    expect(
      normalizeEntityChanges(
        'category-update',
        { id: 'category-1', name: 'Dining' },
        null,
      ),
    ).toEqual({
      categories: {
        updated: [
          expect.objectContaining({ id: 'category-1', name: 'Dining' }),
        ],
      },
    });
    expect(
      normalizeEntityChanges(
        'category-delete',
        { id: 'category-1', transferId: 'category-2' },
        null,
      ),
    ).toEqual({
      categories: { deleted: [{ id: 'category-1', transferId: 'category-2' }] },
    });
    expect(
      normalizeEntityChanges(
        'category-group-create',
        { name: 'Bills' },
        'group-1',
      ),
    ).toEqual({
      categoryGroups: {
        added: [expect.objectContaining({ id: 'group-1', name: 'Bills' })],
      },
    });
    expect(
      normalizeEntityChanges(
        'category-group-update',
        { id: 'group-1', name: 'Monthly' },
        null,
      ),
    ).toEqual({
      categoryGroups: {
        updated: [expect.objectContaining({ id: 'group-1', name: 'Monthly' })],
      },
    });
    expect(
      normalizeEntityChanges('category-group-delete', { id: 'group-1' }, null),
    ).toEqual({
      categoryGroups: { deleted: [{ id: 'group-1', transferId: undefined }] },
    });
    expect(
      normalizeEntityChanges('payee-create', { name: 'Shop' }, 'payee-1'),
    ).toEqual({
      payees: {
        added: [expect.objectContaining({ id: 'payee-1', name: 'Shop' })],
      },
    });
    expect(
      normalizeEntityChanges(
        'payees-batch-change',
        {
          updated: [{ id: 'payee-1', name: 'Store' }],
          deleted: [{ id: 'payee-2' }],
        },
        null,
      ),
    ).toEqual({
      payees: {
        added: [],
        updated: [expect.objectContaining({ id: 'payee-1', name: 'Store' })],
        deleted: [{ id: 'payee-2' }],
      },
    });
    expect(
      normalizeEntityChanges(
        'payees-merge',
        { targetId: 'payee-1', mergeIds: ['payee-2'] },
        null,
      ),
    ).toEqual({
      payeeMerges: [{ targetId: 'payee-1', mergeIds: ['payee-2'] }],
    });
  });
});

describe('normal Node server compatibility', () => {
  it('leaves a non-Cloudflare server untouched when mutation hooks run', async () => {
    resetCloudflareImportStateForTests();
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ status: 'UP' }), {
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);
    await syncMutation('notes-save', { id: 'note-1', note: 'Text' }, null);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith('/health', { cache: 'no-store' });
  });
});
