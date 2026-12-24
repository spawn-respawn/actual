import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  hasHostedCloudflareBudget,
  isCloudflareHealthResponse,
  mutationTablesFor,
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
