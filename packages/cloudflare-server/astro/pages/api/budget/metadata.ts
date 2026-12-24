import type { APIRoute } from 'astro';

import { ownerRoute } from '#astro/owner-route';
import { createBudgetRecordStore } from '#server/budget/budget-record-store';
import type { AdditionalBudgetTable } from '#server/budget/budget-schema';

const sources = {
  'account-groups': 'account_groups',
  'cleanup-groups': 'cleanup_groups',
  rules: 'rules',
  preferences: 'preferences',
  'envelope-allocations': 'zero_budgets',
  'tracking-allocations': 'reflect_budgets',
  'payee-locations': 'payee_locations',
} as const satisfies Record<string, AdditionalBudgetTable>;

export const GET: APIRoute = ownerRoute(async (context, DB) => {
  const operation = context.url.searchParams.get('operation');
  if (!operation || !Object.hasOwn(sources, operation)) {
    return new Response(null, { status: 400 });
  }
  const store = createBudgetRecordStore(DB);
  try {
    const data = await store.list(sources[operation as keyof typeof sources], {
      orderBy: 'sort_order',
    });
    return Response.json(
      {
        data: data.map(({ id, value }) => ({
          ...value,
          id,
          tombstone: false,
        })),
      },
      { headers: { 'Cache-Control': 'private, no-store' } },
    );
  } catch {
    return new Response(null, { status: 500 });
  }
});
