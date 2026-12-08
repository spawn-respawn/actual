import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { useErrorBoundary } from 'react-error-boundary';

import { useResponsive } from '@actual-app/components/hooks/useResponsive';
import { AnimatedLoading } from '@actual-app/components/icons/AnimatedLoading';
import { theme } from '@actual-app/components/theme';
import { View } from '@actual-app/components/view';
import { send } from '@actual-app/core/platform/client/connection';
import * as monthUtils from '@actual-app/core/shared/months';
import type {
  CategoryEntity,
  CategoryGroupEntity,
} from '@actual-app/core/types/models';

import { useBudgetActions } from '#budget';
import { CompactBudget } from '#components/mobile/budget/BudgetPage';
import { useCategories } from '#hooks/useCategories';
import { useLocalPref } from '#hooks/useLocalPref';
import { SheetNameProvider } from '#hooks/useSheetName';
import { useSpreadsheet } from '#hooks/useSpreadsheet';
import { useSyncedPref } from '#hooks/useSyncedPref';

import type { MonthBounds } from './MonthsContext';
import { prewarmAllMonths, prewarmMonth } from './util';

import { WideBudget } from './index';

export type BudgetLayoutProps = {
  startMonth: string;
  monthBounds: MonthBounds;
  budgetType: 'envelope' | 'tracking';
  categories: CategoryEntity[];
  categoryGroups: CategoryGroupEntity[];
  onMonthSelect: (month: string, visibleMonths?: number) => void;
  applyBudgetAction: ReturnType<typeof useBudgetActions>['mutate'];
};

export function ResponsiveBudget() {
  const { isNarrowWidth } = useResponsive();
  const { showBoundary } = useErrorBoundary();
  const [startMonthPref, setStartMonth] = useLocalPref('budget.startMonth');
  const startMonth = startMonthPref || monthUtils.currentMonth();
  const [budgetTypePref] = useSyncedPref('budgetType');
  const budgetType = budgetTypePref === 'tracking' ? 'tracking' : 'envelope';
  const spreadsheet = useSpreadsheet();
  const { data } = useCategories();
  const { mutate: applyBudgetAction } = useBudgetActions();
  const [monthBounds, setMonthBounds] = useState<MonthBounds>();
  const selection = useRef(0);

  const initialize = useEffectEvent(async (signal: AbortSignal) => {
    const bounds = await send('get-budget-bounds');
    if (signal.aborted) return;
    if (isNarrowWidth) {
      await prewarmMonth(budgetType, spreadsheet, startMonth);
    } else {
      await prewarmAllMonths(budgetType, spreadsheet, bounds, startMonth);
    }
    if (!signal.aborted) {
      setMonthBounds(bounds);
    }
  });

  useEffect(() => {
    const controller = new AbortController();
    void initialize(controller.signal).catch(error => {
      if (!controller.signal.aborted) showBoundary(error);
    });
    return () => {
      controller.abort();
      selection.current += 1;
    };
  }, [budgetType, showBoundary, spreadsheet]);

  function onMonthSelect(month: string, visibleMonths?: number) {
    const requested = ++selection.current;
    if (visibleMonths === undefined) {
      // The compact view has no adjacent cells to preload before a tap.
      void prewarmMonth(budgetType, spreadsheet, month).then(
        () => {
          if (requested === selection.current) setStartMonth(month);
        },
        error => {
          if (requested === selection.current) showBoundary(error);
        },
      );
    } else if (month !== startMonth) {
      setStartMonth(month);
      const adjacent =
        month < startMonth
          ? monthUtils.subMonths(month, 1)
          : monthUtils.addMonths(month, visibleMonths);
      // Speculative: failing to preload a nearby month shouldn't block navigation.
      void prewarmMonth(budgetType, spreadsheet, adjacent).catch(
        () => undefined,
      );
    }
  }

  if (!monthBounds || !data) {
    return (
      <View
        style={{
          flex: 1,
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: isNarrowWidth
            ? theme.mobilePageBackground
            : theme.pageBackground,
        }}
      >
        <AnimatedLoading width={25} height={25} />
      </View>
    );
  }

  const Layout = isNarrowWidth ? CompactBudget : WideBudget;
  return (
    <SheetNameProvider name={monthUtils.sheetForMonth(startMonth)}>
      <Layout
        startMonth={startMonth}
        monthBounds={monthBounds}
        budgetType={budgetType}
        categories={data.list}
        categoryGroups={data.grouped}
        onMonthSelect={onMonthSelect}
        applyBudgetAction={applyBudgetAction}
      />
    </SheetNameProvider>
  );
}
