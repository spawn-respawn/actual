import type { APIRoute } from 'astro';

import { json, ownerRoute } from '#astro/owner-route';
import { moveBudgetMoney, parseBudgetMove } from '#server/budget/budget-move';

export const POST: APIRoute = ownerRoute(async ({ request }, DB) => {
  const input = parseBudgetMove(await request.json().catch(() => null));
  if (!input) {
    return json(
      {
        error:
          'expected month, distinct from and to values, and a positive amount in cents (optional for cover)',
      },
      400,
    );
  }
  const amount = await moveBudgetMoney(DB, input);
  if (!amount) {
    return json(
      { error: 'move unavailable for this budget, category, or amount' },
      409,
    );
  }
  return json({ ...input, amount }, 200);
});
