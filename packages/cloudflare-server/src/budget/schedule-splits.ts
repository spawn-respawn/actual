type ScheduledSplit = {
  id: string;
  amount: number;
  category: string | null;
  notes: string | null;
};

type SplitAllocation = {
  id: string;
  method?: 'fixed-amount' | 'fixed-percent' | 'remainder';
  value?: number;
  amount?: number;
  category: string | null;
  notes: string | null;
};

// Only interpret literal actions whose effects we can reproduce in D1.
export function planScheduledSplits(
  actions: unknown,
  id: string,
  total: number,
) {
  if (!Array.isArray(actions) || actions.length > 100) return null;
  const splits = new Map<number, SplitAllocation>();
  for (const action of actions) {
    if (!action || typeof action !== 'object') return null;
    if (action.op === 'link-schedule' && action.value === id) continue;
    const { options, value } = action;
    const index = options?.splitIndex;
    if (
      typeof index !== 'number' ||
      !Number.isInteger(index) ||
      index < 1 ||
      index > 50 ||
      (options.formula !== undefined && options.formula !== null) ||
      (options.template !== undefined && options.template !== null)
    ) {
      return null;
    }
    const split = splits.get(index) ?? {
      id: crypto.randomUUID(),
      category: null,
      notes: null,
    };
    if (action.op === 'set-split-amount') {
      if (split.method !== undefined) return null;
      if (
        options.method === 'fixed-amount' &&
        typeof value === 'number' &&
        Number.isSafeInteger(value) &&
        Math.abs(value) <= 999999999999
      ) {
        split.method = 'fixed-amount';
        split.value = value;
      } else if (
        options.method === 'fixed-percent' &&
        typeof value === 'number' &&
        Number.isFinite(value) &&
        Math.abs(value) <= 10000
      ) {
        split.method = 'fixed-percent';
        split.value = value;
      } else if (options.method === 'remainder') {
        split.method = 'remainder';
        split.value = undefined;
      } else {
        return null;
      }
    } else if (
      action.op === 'set' &&
      action.field === 'category' &&
      (value === null || (typeof value === 'string' && value.length <= 256))
    ) {
      split.category = value;
    } else if (
      action.op === 'set' &&
      action.field === 'notes' &&
      typeof value === 'string' &&
      value.length <= 5000
    ) {
      split.notes = value;
    } else {
      return null;
    }
    splits.set(index, split);
  }
  if (!splits.size) return [];
  const ordered = [...splits]
    .sort(([a], [b]) => a - b)
    .map(([, split]) => split);
  if (ordered.some(split => split.method === undefined)) return null;

  let allocated = 0;
  for (const split of ordered) {
    if (split.method !== 'fixed-amount') continue;
    split.amount = split.value ?? 0;
    allocated += split.amount;
  }
  const afterFixed = total - allocated;
  for (const split of ordered) {
    if (split.method !== 'fixed-percent') continue;
    const amount = Math.round(afterFixed * ((split.value ?? 0) / 100));
    if (!Number.isSafeInteger(amount) || Math.abs(amount) > 999999999999) {
      return null;
    }
    split.amount = amount;
    allocated += amount;
  }
  const remainder = ordered.filter(split => split.method === 'remainder');
  if (remainder.length > 0) {
    const afterPercent = total - allocated;
    const each = Math.round(afterPercent / remainder.length);
    if (!Number.isSafeInteger(each) || Math.abs(each) > 999999999999) {
      return null;
    }
    for (const split of remainder) {
      split.amount = each;
      allocated += each;
    }
    const lastRemainder = remainder[remainder.length - 1];
    if (!lastRemainder) return null;
    lastRemainder.amount = (lastRemainder.amount ?? 0) + (total - allocated);
  }
  const result: ScheduledSplit[] = ordered.map(split => ({
    id: split.id,
    amount: split.amount ?? 0,
    category: split.category,
    notes: split.notes,
  }));
  return result.length >= 2 &&
    result.reduce((sum, split) => sum + split.amount, 0) === total
    ? result
    : null;
}
