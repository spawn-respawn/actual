type ScheduledSplit = {
  id: string;
  amount: number;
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
  const splits = new Map<
    number,
    Omit<ScheduledSplit, 'amount'> & { amount?: number }
  >();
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
      options.formula ||
      options.template
    ) {
      return null;
    }
    const split = splits.get(index) ?? {
      id: crypto.randomUUID(),
      category: null,
      notes: null,
    };
    if (
      action.op === 'set-split-amount' &&
      options.method === 'fixed-amount' &&
      typeof value === 'number' &&
      Number.isSafeInteger(value) &&
      Math.abs(value) <= 999999999999
    ) {
      if (split.amount !== undefined) return null;
      split.amount = value;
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
  const result: ScheduledSplit[] = [];
  for (const [, split] of [...splits].sort(([a], [b]) => a - b)) {
    if (split.amount === undefined) return null;
    result.push({ ...split, amount: split.amount });
  }
  return result.length >= 2 &&
    result.reduce((sum, split) => sum + split.amount, 0) === total
    ? result
    : null;
}
