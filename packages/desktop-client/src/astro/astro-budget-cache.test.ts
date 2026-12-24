import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  clearAstroBudgetReads,
  reuseAstroBudgetRead,
} from './astro-budget-cache';

describe('hosted budget read cache', () => {
  afterEach(() => {
    clearAstroBudgetReads();
    vi.useRealTimers();
  });

  it('shares equivalent in-flight reads and reuses a recent response', async () => {
    vi.useFakeTimers();
    const load = vi.fn().mockResolvedValueOnce(1).mockResolvedValueOnce(2);
    const first = reuseAstroBudgetRead('report', load);
    expect(reuseAstroBudgetRead('report', load)).toBe(first);
    await expect(first).resolves.toBe(1);
    await expect(reuseAstroBudgetRead('report', load)).resolves.toBe(1);
    expect(load).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(15_001);
    await expect(reuseAstroBudgetRead('report', load)).resolves.toBe(2);
  });

  it('retries failures and does not reuse reads after invalidation', async () => {
    const load = vi
      .fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(1)
      .mockResolvedValueOnce(2);
    await expect(reuseAstroBudgetRead('register', load)).rejects.toThrow(
      'offline',
    );
    await expect(reuseAstroBudgetRead('register', load)).resolves.toBe(1);
    clearAstroBudgetReads();
    await expect(reuseAstroBudgetRead('register', load)).resolves.toBe(2);
  });
});
