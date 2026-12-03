import { useEffect } from 'react';

import {
  extractScheduleConds,
  getStatus,
} from '@actual-app/core/shared/schedules';
import type {
  RuleActionEntity,
  RuleConditionEntity,
  ScheduleEntity,
} from '@actual-app/core/types/models';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { clearAstroBudgetReads } from '#astro-budget-cache';

import { useSyncedPref } from './useSyncedPref';

type ScheduleRow = {
  id: string;
  schedule: string;
  rule: string;
  next_date: number | null;
  has_transaction: number;
};

const schedulesKey = ['d1-schedules'];

export function deserializeAstroSchedules(data: ScheduleRow[]) {
  try {
    return data.map(row => {
      const saved = JSON.parse(row.schedule) as Partial<ScheduleEntity>;
      const rule = JSON.parse(row.rule) as {
        conditions?: string | RuleConditionEntity[];
        actions?: string | RuleActionEntity[];
      };
      const conditions =
        typeof rule.conditions === 'string'
          ? (JSON.parse(rule.conditions) as RuleConditionEntity[])
          : (rule.conditions ?? []);
      const actions =
        typeof rule.actions === 'string'
          ? (JSON.parse(rule.actions) as RuleActionEntity[])
          : (rule.actions ?? []);
      const { payee, account, amount, date } = extractScheduleConds(conditions);
      const nextDate = row.next_date
        ? String(row.next_date).replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3')
        : '';
      const schedule: ScheduleEntity = {
        ...saved,
        id: row.id,
        rule: saved.rule ?? '',
        tombstone: false,
        next_date: nextDate,
        completed: Boolean(saved.completed),
        posts_transaction: Boolean(saved.posts_transaction),
        _payee: payee?.value ?? '',
        _account: account?.value ?? '',
        _amount: amount?.value ?? 0,
        _amountOp: amount?.op ?? 'is',
        _date: date?.value ?? '',
        _conditions: conditions,
        _actions: actions,
      };
      return { schedule, hasTransaction: Boolean(row.has_transaction) };
    });
  } catch (cause) {
    throw new Error('Could not read D1 schedules', { cause });
  }
}

export function useAstroScheduleAction() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (data: {
      id: string;
      action:
        | 'complete'
        | 'delete'
        | 'post-transaction'
        | 'post-transaction-today'
        | 'restart'
        | 'skip';
    }) => {
      const response = await fetch('/api/budget/schedules', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
      });
      if (!response.ok) throw new Error('Could not update schedule');
    },
    onSuccess: () => {
      clearAstroBudgetReads();
      return client.invalidateQueries({ queryKey: schedulesKey });
    },
  });
}

export function useAstroSchedules(enabled: boolean) {
  const [upcomingLength] = useSyncedPref('upcomingScheduledTransactionLength');
  const client = useQueryClient();
  useEffect(() => {
    const invalidate = () =>
      void client.invalidateQueries({ queryKey: schedulesKey });
    window.addEventListener('actual-d1-schedules-changed', invalidate);
    return () =>
      window.removeEventListener('actual-d1-schedules-changed', invalidate);
  }, [client]);
  return useQuery({
    queryKey: schedulesKey,
    enabled,
    queryFn: async ({ signal }) => {
      const response = await fetch('/api/budget/schedules', { signal });
      if (!response.ok) throw new Error('Could not load schedules');
      const { data }: { data: ScheduleRow[] } = await response.json();
      return deserializeAstroSchedules(data);
    },
    select: entries => ({
      schedules: entries.map(({ schedule }) => schedule),
      statuses: new Map(
        entries.map(({ schedule, hasTransaction }) => [
          schedule.id,
          getStatus(
            schedule.next_date,
            schedule.completed,
            hasTransaction,
            schedule.custom_upcoming_length ?? upcomingLength,
          ),
        ]),
      ),
    }),
  });
}
