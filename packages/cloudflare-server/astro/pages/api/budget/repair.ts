import type { APIRoute } from 'astro';

import { ownerRoute } from '#astro/owner-route';
import { repairSplitTransactions } from '#server/budget/register-maintenance';

export const POST: APIRoute = ownerRoute(async (_context, DB) => {
  return Response.json(await repairSplitTransactions(DB), {
    headers: { 'Cache-Control': 'private, no-store' },
  });
});
