import type { APIRoute } from 'astro';

import { ownerRoute } from '#astro/owner-route';
import { applyBudgetAction } from '#server/budget/budget-actions';

export const POST: APIRoute = ownerRoute(async (context, DB) => {
  const input: unknown = await context.request.json().catch(() => null);
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return new Response(null, { status: 400 });
  }
  const result = await applyBudgetAction(DB, input as Record<string, unknown>);
  return new Response(null, {
    status: result === 'ok' ? 204 : result === 'invalid' ? 400 : 409,
  });
});
