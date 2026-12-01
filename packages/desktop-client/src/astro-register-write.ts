// Batch writes use the hosted API's field names. Omitted patch fields
// must stay omitted; null explicitly clears a nullable field.
const transactionFields = {
  account: 'accountId',
  payee: 'payeeId',
  category: 'categoryId',
  date: 'date',
  amount: 'amount',
  notes: 'notes',
  cleared: 'cleared',
  reconciled: 'reconciled',
  sort_order: 'sortOrder',
} as const;

function mapTransaction(row: Record<string, unknown>, allowLinked = false) {
  if (!allowLinked && (row.is_parent || row.is_child || row.transfer_id)) {
    throw new Error(
      'Split and transfer editing is not available in the D1 preview',
    );
  }
  const result: Record<string, unknown> = { id: row.id };
  for (const [key, field] of Object.entries(transactionFields)) {
    const value = row[key];
    if (value === undefined) continue;
    result[field] =
      key === 'date' && typeof value === 'string'
        ? Number(value.replaceAll('-', ''))
        : value;
  }
  return result;
}

function rows(value: unknown) {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Error('Expected transaction rows');
  return value.map((row: unknown) => {
    if (
      !row ||
      typeof row !== 'object' ||
      !('id' in row) ||
      typeof row.id !== 'string'
    ) {
      throw new Error('Expected a transaction id');
    }
    return row as Record<string, unknown>;
  });
}

export function linkedEntryPatch(args: Record<string, unknown>) {
  if (rows(args.added).length || rows(args.deleted).length) return null;
  // Recalculating a split can also change its parent's derived error.
  // Only count patches with fields that are persisted in D1.
  const updated = rows(args.updated)
    .map(row => mapTransaction(row, true))
    .filter(row => Object.keys(row).length > 1);
  return updated.length === 1 ? updated[0] : null;
}

export function registerChanges(args: Record<string, unknown>) {
  return {
    added: rows(args.added).map(row => ({
      accountId: null,
      payeeId: null,
      categoryId: null,
      description: null,
      notes: null,
      financialId: null,
      type: null,
      location: null,
      error: null,
      importedDescription: null,
      transferredId: null,
      sortOrder: null,
      tombstone: false,
      startingBalanceFlag: false,
      isParent: false,
      isChild: false,
      ...mapTransaction(row),
    })),
    updated: rows(args.updated).map(row => mapTransaction(row)),
    deleted: rows(args.deleted).map(row => {
      mapTransaction(row);
      return { id: row.id };
    }),
  };
}
