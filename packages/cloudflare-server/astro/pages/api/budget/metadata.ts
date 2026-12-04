import type { APIRoute } from 'astro';

import { bindings } from '#astro/bindings';
import { authorizeOwner, ownerConfigured } from '#astro/owner-session';

const sources = {
  'account-groups': 'account_groups',
  'cleanup-groups': 'cleanup_groups',
  rules: 'rules',
  preferences: 'preferences',
  'envelope-allocations': 'zero_budgets',
  'tracking-allocations': 'reflect_budgets',
  'payee-locations': 'payee_locations',
} as const;

export const GET: APIRoute = async context => {
  const { DB, SINGLE_USER_TOKEN } = bindings;
  if (!DB || !SINGLE_USER_TOKEN || !ownerConfigured(bindings)) {
    return new Response(null, { status: 503 });
  }
  const status = await authorizeOwner(context, SINGLE_USER_TOKEN);
  if (status !== 200) return new Response(null, { status });
  const operation = context.url.searchParams.get('operation');
  if (!operation || !Object.hasOwn(sources, operation)) {
    return new Response(null, { status: 400 });
  }
  const { results } = await DB.prepare(
    `SELECT record_key AS id, row_json FROM budget_records WHERE table_name = ?
     AND COALESCE(json_extract(row_json, '$.tombstone'), 0) = 0
     ORDER BY json_extract(row_json, '$.sort_order'), record_key`,
  )
    .bind(sources[operation as keyof typeof sources])
    .all<{ id: string; row_json: string }>();
  try {
    const data = results.map(({ id, row_json }) => {
      const row = JSON.parse(row_json) as Record<string, unknown>;
      return { ...row, id, tombstone: false };
    });
    return Response.json(
      { data },
      { headers: { 'Cache-Control': 'private, no-store' } },
    );
  } catch {
    return new Response(null, { status: 500 });
  }
};
