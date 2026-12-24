import type { APIRoute } from 'astro';

import { json, ownerRoute } from '#astro/owner-route';
import { createLedgerAccount } from '#server/budget/ledger';

export const POST: APIRoute = ownerRoute(async (context, DB) => {
  const input: unknown = await context.request.json().catch(() => null);
  if (
    !input ||
    typeof input !== 'object' ||
    !('name' in input) ||
    typeof input.name !== 'string' ||
    !input.name.trim() ||
    input.name.length > 100 ||
    !('balance' in input) ||
    typeof input.balance !== 'number' ||
    !Number.isSafeInteger(input.balance) ||
    !('offBudget' in input) ||
    typeof input.offBudget !== 'boolean'
  ) {
    return json(
      {
        error: 'Expected a name, opening balance in cents, and off-budget flag',
      },
      400,
    );
  }
  const date = Number(
    new Date().toISOString().slice(0, 10).replaceAll('-', ''),
  );
  const id = await createLedgerAccount(
    DB,
    input.name.trim(),
    input.balance,
    date,
    input.offBudget,
  );
  return json({ id }, 201);
});
