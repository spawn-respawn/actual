import {
  Button as AriaButton,
  CalendarCell,
  CalendarGrid,
  CalendarGridBody,
  CalendarGridHeader,
  CalendarHeaderCell,
  CalendarMonthPicker,
  I18nProvider,
  RangeCalendar,
} from 'react-aria-components';

import './DayRangeCalendar.css';
import { parseDate } from '@internationalized/date';

import { SvgCheveronLeft, SvgCheveronRight } from '#icons/v1';
import { View } from '#View';

import type { DateRangePickerLabels, FirstDayOfWeek } from './util';
import { YearSelect } from './YearSelect';

type DayRangeCalendarProps = {
  /** Inclusive day-shaped (`yyyy-MM-dd`) range and bounds. */
  start: string;
  end: string;
  min: string;
  max: string;
  firstDayOfWeek: FirstDayOfWeek;
  locale: string;
  labels: Pick<
    DateRangePickerLabels,
    'dateRange' | 'previousMonth' | 'nextMonth' | 'year'
  >;
  onChange: (start: string, end: string) => void;
};

/** Day-granularity range calendar with month/year dropdowns in the header. */
export function DayRangeCalendar({
  start,
  end,
  min,
  max,
  firstDayOfWeek,
  locale,
  labels,
  onChange,
}: DayRangeCalendarProps) {
  return (
    <View className="actual-day-range-calendar">
      <I18nProvider locale={locale}>
        <RangeCalendar
          aria-label={labels.dateRange}
          value={{ start: parseDate(start), end: parseDate(end) }}
          minValue={parseDate(min)}
          maxValue={parseDate(max)}
          firstDayOfWeek={firstDayOfWeek}
          onChange={range =>
            onChange(range.start.toString(), range.end.toString())
          }
        >
          <View className="calendar-header">
            <AriaButton slot="previous" aria-label={labels.previousMonth}>
              <SvgCheveronLeft width={16} height={16} />
            </AriaButton>
            <CalendarMonthPicker format="long">
              {({ 'aria-label': ariaLabel, value, onChange, items }) => (
                <select
                  aria-label={ariaLabel}
                  value={value as number}
                  onChange={e => onChange(Number(e.target.value))}
                >
                  {items.map(item => (
                    <option key={item.id} value={item.id}>
                      {item.formatted}
                    </option>
                  ))}
                </select>
              )}
            </CalendarMonthPicker>
            <YearSelect label={labels.year} />
            <AriaButton slot="next" aria-label={labels.nextMonth}>
              <SvgCheveronRight width={16} height={16} />
            </AriaButton>
          </View>
          <CalendarGrid weekdayStyle="narrow">
            <CalendarGridHeader>
              {day => <CalendarHeaderCell>{day}</CalendarHeaderCell>}
            </CalendarGridHeader>
            <CalendarGridBody>
              {date => <CalendarCell date={date} />}
            </CalendarGridBody>
          </CalendarGrid>
        </RangeCalendar>
      </I18nProvider>
    </View>
  );
}
