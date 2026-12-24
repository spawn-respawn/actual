import type { APIRoute } from 'astro';

import { json, ownerRoute } from '#astro/owner-route';
import {
  readLedgerSplit,
  updateLedgerSplit,
} from '#server/budget/ledger-splits';
import {
  parseLedgerDate,
  updateLedgerTransfer,
} from '#server/budget/ledger-transfers';
import { readLedgerTransfer } from '#server/budget/transaction-reads';

export const PATCH: APIRoute = ownerRoute(async (context, DB) => {
  const input: unknown = await context.request.json().catch(() => null);
  if (
    !input ||
    typeof input !== 'object' ||
    !('id' in input) ||
    typeof input.id !== 'string' ||
    input.id.length > 256
  ) {
    return json({ handled: false }, 400);
  }
  const { id } = input;
  const row = await DB.prepare(
    'SELECT parent_id, transferred_id FROM budget_transactions WHERE id = ? AND tombstone = 0',
  )
    .bind(id)
    .first<{ parent_id: string | null; transferred_id: string | null }>();
  if (!row?.parent_id && !row?.transferred_id) {
    return json({ handled: false });
  }
  const patch = input as Record<string, unknown>;
  const fields = Object.keys(patch).filter(field => field !== 'id');
  const notes = patch.notes;
  if (
    !fields.length ||
    (notes !== undefined && (typeof notes !== 'string' || notes.length > 500))
  ) {
    return json({ handled: false }, 400);
  }
  if (row.transferred_id) {
    if (
      fields.some(
        field => !['notes', 'amount', 'date', 'sortOrder'].includes(field),
      )
    ) {
      return json({ handled: false }, 409);
    }
    const current = await readLedgerTransfer(DB, id, null);
    if (!current) return json({ handled: false }, 409);
    const date =
      patch.date === undefined
        ? current.date
        : parseLedgerDate(
            typeof patch.date === 'number'
              ? String(patch.date).replace(
                  /^(\d{4})(\d{2})(\d{2})$/,
                  '$1-$2-$3',
                )
              : null,
          );
    const amount = patch.amount ?? current.amount;
    if (
      !date ||
      typeof amount !== 'number' ||
      Math.sign(amount) !== Math.sign(current.amount)
    ) {
      return json({ handled: false }, 409);
    }
    const saved = await updateLedgerTransfer(DB, id, null, {
      date,
      amount: Math.abs(amount),
      notes: typeof notes === 'string' ? notes : current.notes,
      revision: current.revision,
    });
    return json({ handled: saved }, saved ? 200 : 409);
  }

  if (
    !row.parent_id ||
    fields.some(field => !['notes', 'categoryId'].includes(field))
  ) {
    return json({ handled: false }, 409);
  }
  const category = patch.categoryId;
  if (
    category !== undefined &&
    category !== null &&
    (typeof category !== 'string' || category.length > 256)
  ) {
    return json({ handled: false }, 400);
  }
  const split = await readLedgerSplit(DB, row.parent_id, null);
  if (!split?.lines.some(line => line.id === id)) {
    return json({ handled: false }, 409);
  }
  const saved = await updateLedgerSplit(
    DB,
    row.parent_id,
    null,
    split.revision,
    split.lines.map(line =>
      line.id === id
        ? {
            ...line,
            notes: typeof notes === 'string' ? notes : line.notes,
            category: category === undefined ? line.category : category,
          }
        : line,
    ),
  );
  return json({ handled: saved }, saved ? 200 : 409);
});
