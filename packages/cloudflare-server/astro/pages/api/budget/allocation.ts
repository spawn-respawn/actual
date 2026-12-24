import type { APIRoute } from 'astro';

import { json, ownerRoute } from '#astro/owner-route';
import {
  parseAllocationEdit,
  setBudgetAllocation,
} from '#server/budget/budget-allocation';

export const PUT: APIRoute = ownerRoute(async ({ request }, DB) => {
  const input = parseAllocationEdit(await request.json().catch(() => null));
  if (!input) {
    return json(
      {
        error: 'expected month, category, mode, and an integer amount in cents',
      },
      400,
    );
  }
  if (!(await setBudgetAllocation(DB, input))) {
    return json(
      {
        error: 'category is unavailable for allocation or budget mode changed',
      },
      409,
    );
  }
  return json(input, 200);
});
