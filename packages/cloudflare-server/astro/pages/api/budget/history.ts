import type { APIRoute } from 'astro';

import { bindings } from '#astro/bindings';
import { authorizeOwner, ownerConfigured } from '#astro/owner-session';
import { readLedgerUndo, undoLedgerChange } from '#server/budget/ledger-undo';

export const POST: APIRoute = async context => {
  const { DB, SINGLE_USER_TOKEN } = bindings;
  if (!DB || !SINGLE_USER_TOKEN || !ownerConfigured(bindings)) {
    return new Response(null, { status: 503 });
  }
  const status = await authorizeOwner(context, SINGLE_USER_TOKEN);
  if (status !== 200) return new Response(null, { status });
  const body: unknown = await context.request.json().catch(() => null);
  if (
    !body ||
    typeof body !== 'object' ||
    !('action' in body) ||
    (body.action !== 'undo' && body.action !== 'redo')
  ) {
    return new Response(null, { status: 400 });
  }
  const redo = body.action === 'redo';
  const entry = await readLedgerUndo(DB, redo);
  if (!entry) return new Response(null, { status: 204 });
  const changed = await undoLedgerChange(DB, entry.revision, redo);
  return new Response(null, { status: changed ? 204 : 409 });
};
