import type { IRuleOptions } from '@rschedule/core';

import type { RecurConfig } from '#types/schedule-recurrence';

type ScheduleRuleOptions = IRuleOptions & {
  frequency: string;
  interval?: number;
  byHourOfDay?: number[];
};

export function recurConfigToRSchedule(config: RecurConfig) {
  const base: ScheduleRuleOptions = {
    start: new Date(`${config.start}T12:00:00`),
    frequency: config.frequency.toUpperCase(),
    byHourOfDay: [12],
  };

  if (config.interval) {
    base.interval = config.interval;
  }

  switch (config.endMode) {
    case 'after_n_occurrences':
      base.count = config.endOccurrences;
      break;
    case 'on_date':
      if (config.endDate) base.end = new Date(`${config.endDate}T12:00:00`);
      break;
    default:
      break;
  }

  const abbrevDay = (name: string) => name.slice(0, 2).toUpperCase();

  switch (config.frequency) {
    case 'daily':
      // Nothing to do
      return [base];
    case 'weekly':
      // Nothing to do
      return [base];
    case 'monthly':
      if (config.patterns && config.patterns.length > 0) {
        const days = config.patterns.filter(p => p.type === 'day');
        const dayNames = config.patterns.filter(p => p.type !== 'day');

        return [
          ...(days.length
            ? [{ ...base, byDayOfMonth: days.map(p => p.value) }]
            : []),
          ...(dayNames.length
            ? [
                {
                  ...base,
                  byDayOfWeek: dayNames.map(p => [abbrevDay(p.type), p.value]),
                },
              ]
            : []),
        ];
      } else {
        // Nothing to do
        return [base];
      }
    case 'yearly':
      return [base];
    default:
      throw new Error('Invalid recurring date config');
  }
}

export { RSchedule } from '#server/util/rschedule';
