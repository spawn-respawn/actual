import type { APIRoute } from 'astro';

import { bindings } from '#astro/bindings';
import { authorizeOwner, ownerConfigured } from '#astro/owner-session';
import { createLedgerAccount } from '#server/budget/ledger';

function json(body: { id: string } | { error: string }, status: number) {
  return Response.json(body, {
    status,
    headers: { 'Cache-Control': 'private, no-store' },
  });
}

export const POST: APIRoute = async context => {
  const { DB, SINGLE_USER_TOKEN } = bindings;
  if (!DB || !SINGLE_USER_TOKEN || !ownerConfigured(bindings)) {
    return json({ error: 'Server not configured' }, 503);
  }
  const status = await authorizeOwner(context, SINGLE_USER_TOKEN);
  if (status !== 200) return json({ error: 'Unauthorized request' }, status);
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
};
