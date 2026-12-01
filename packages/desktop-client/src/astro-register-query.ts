import type { TransactionEntity } from '@actual-app/core/types/models';

type RegisterRow = Omit<TransactionEntity, 'date'> & { date: number };

export function registerParams(query: Record<string, unknown>) {
  const params = new URLSearchParams();
  const selection = Array.isArray(query.selectExpressions)
    ? query.selectExpressions[0]?.result
    : null;
  if (query.calculation) {
    if (selection?.$sum === '$amount') params.set('kind', 'sum');
    else if (selection?.$count === '*') params.set('kind', 'count');
    else if (selection?.$count === '$id') params.set('kind', 'count');
    else throw new Error('Unsupported D1 register calculation');
  }
  for (const key of ['limit', 'offset'] as const) {
    if (typeof query[key] === 'number') params.set(key, String(query[key]));
  }
  const filters: unknown[] = Array.isArray(query.filterExpressions)
    ? [...query.filterExpressions]
    : [];
  for (const filter of filters) {
    if (!filter || typeof filter !== 'object') {
      throw new Error('Unsupported register filter');
    }
    for (const [key, raw] of Object.entries(filter)) {
      const value =
        raw && typeof raw === 'object' && '$eq' in raw ? raw.$eq : raw;
      if (key === '$and' && Array.isArray(value)) {
        filters.push(...value);
      } else if (
        (key === 'account' || key === 'id') &&
        typeof value === 'string'
      ) {
        params.set(key, value);
      } else if (
        [
          'account.offbudget',
          'account.closed',
          'cleared',
          'reconciled',
        ].includes(key) &&
        typeof value === 'boolean'
      ) {
        params.set(key.replace('account.', ''), value ? '1' : '0');
      } else if (key === 'category' && value === null) {
        params.set('uncategorized', '1');
      } else if (
        params.has('uncategorized') &&
        ((key === 'is_parent' && value === false) ||
          (key === '$or' &&
            Array.isArray(value) &&
            value.some(part => part?.['payee.transfer_acct'] === null)))
      ) {
        // Covered by the register endpoint's uncategorized predicate.
      } else if (key === '$or' && typeof raw?.notes?.$like === 'string') {
        params.set(
          'search',
          raw.notes.$like
            .slice(1, -1)
            .replace(/\\([\\%?])/g, '$1')
            .slice(0, 100),
        );
      } else {
        throw new Error('This filter is not supported by the D1 register');
      }
    }
  }
  return params;
}

export function groupRegisterRows(rows: RegisterRow[]) {
  const parents = new Map<string, TransactionEntity>();
  const result: TransactionEntity[] = [];
  for (const row of rows) {
    const date = String(row.date);
    const transaction = {
      ...row,
      date: `${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6, 8)}`,
      is_parent: Boolean(row.is_parent),
      is_child: Boolean(row.is_child),
      cleared: Boolean(row.cleared),
      reconciled: Boolean(row.reconciled),
      starting_balance_flag: Boolean(row.starting_balance_flag),
    };
    if (transaction.is_child) {
      if (transaction.parent_id) {
        parents.get(transaction.parent_id)?.subtransactions?.push(transaction);
      }
    } else {
      if (transaction.is_parent) {
        transaction.subtransactions = [];
        parents.set(transaction.id, transaction);
      }
      result.push(transaction);
    }
  }
  return result;
}
