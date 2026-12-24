import type { APIRoute } from 'astro';

import { ownerRoute } from '#astro/owner-route';
import { readLedgerUndo, undoLedgerChange } from '#server/budget/ledger-undo';

export const POST: APIRoute = ownerRoute(async (context, DB) => {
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
});
