import type { APIRoute } from 'astro';

import { bindings } from '#astro/bindings';
import { authorizeOwner, ownerConfigured } from '#astro/owner-session';
import {
  readReconciliation,
  reconcileLedgerAccount,
} from '#server/budget/ledger-reconciliation';

export const POST: APIRoute = async context => {
  const { DB, SINGLE_USER_TOKEN } = bindings;
  if (!DB || !SINGLE_USER_TOKEN || !ownerConfigured(bindings)) {
    return new Response(null, { status: 503 });
  }
  const status = await authorizeOwner(context, SINGLE_USER_TOKEN);
  if (status !== 200) return new Response(null, { status });
  const input: unknown = await context.request.json().catch(() => null);
  if (
    !input ||
    typeof input !== 'object' ||
    !('account' in input) ||
    typeof input.account !== 'string' ||
    !input.account ||
    input.account.length > 256 ||
    !('balance' in input) ||
    typeof input.balance !== 'number' ||
    !Number.isSafeInteger(input.balance)
  ) {
    return new Response(null, { status: 400 });
  }
  // The SPA reconciles all cleared transactions, with no statement date.
  const date = 99991231;
  const state = await readReconciliation(DB, input.account, date);
  if (!state || state.balance !== input.balance) {
    return new Response(null, { status: 409 });
  }
  if (!state.count) return new Response(null, { status: 204 });
  const committed = await reconcileLedgerAccount(
    DB,
    input.account,
    date,
    input.balance,
    state.revision,
  );
  return new Response(null, { status: committed ? 204 : 409 });
};
