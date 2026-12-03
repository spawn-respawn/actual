import React, { useCallback, useMemo, useState } from 'react';
import { ErrorBoundary } from 'react-error-boundary';
import { Trans, useTranslation } from 'react-i18next';

import { Button } from '@actual-app/components/button';
import { theme } from '@actual-app/components/theme';
import { View } from '@actual-app/components/view';
import { send } from '@actual-app/core/platform/client/connection';
import { q } from '@actual-app/core/shared/query';
import type { ScheduleEntity } from '@actual-app/core/types/models';

import { isAstroBudget } from '#astro-budget-mode';
import { Search } from '#components/common/Search';
import { FeatureErrorFallback } from '#components/FeatureErrorFallback';
import { Page } from '#components/Page';
import {
  useAstroScheduleAction,
  useAstroSchedules,
} from '#hooks/useAstroSchedules';
import { useSchedules } from '#hooks/useSchedules';
import { pushModal } from '#modals/modalsSlice';
import { useDispatch } from '#redux';

import { SchedulesTable } from './SchedulesTable';
import type { ScheduleItemAction } from './SchedulesTable';

export function Schedules() {
  const { t } = useTranslation();

  const dispatch = useDispatch();
  const [filter, setFilter] = useState('');

  const onEdit = useCallback(
    (id: ScheduleEntity['id']) => {
      dispatch(
        pushModal({ modal: { name: 'schedule-edit', options: { id } } }),
      );
    },
    [dispatch],
  );

  const onAdd = useCallback(() => {
    dispatch(pushModal({ modal: { name: 'schedule-edit', options: {} } }));
  }, [dispatch]);

  const onDiscover = useCallback(() => {
    dispatch(pushModal({ modal: { name: 'schedules-discover' } }));
  }, [dispatch]);

  const onChangeUpcomingLength = useCallback(() => {
    dispatch(pushModal({ modal: { name: 'schedules-upcoming-length' } }));
  }, [dispatch]);

  const onAction = useCallback(
    async (name: ScheduleItemAction, id: ScheduleEntity['id']) => {
      switch (name) {
        case 'post-transaction':
          await send('schedule/post-transaction', { id });
          break;
        case 'post-transaction-today':
          await send('schedule/post-transaction', { id, today: true });
          break;
        case 'skip':
          await send('schedule/skip-next-date', { id });
          break;
        case 'complete':
          await send('schedule/update', {
            schedule: { id, completed: true },
          });
          break;
        case 'restart':
          await send('schedule/update', {
            schedule: { id, completed: false },
            resetNextDate: true,
          });
          break;
        case 'delete':
          await send('schedule/delete', { id });
          break;
        default:
          throw new Error(`Unknown action: ${String(name)}`);
      }
    },
    [],
  );

  const schedulesQuery = useMemo(() => q('schedules').select('*'), []);
  const local = useSchedules({
    query: isAstroBudget ? undefined : schedulesQuery,
  });
  const hosted = useAstroSchedules(isAstroBudget);
  const hostedAction = useAstroScheduleAction();
  function onHostedAction(action: ScheduleItemAction, id: string) {
    if (
      action === 'complete' ||
      action === 'delete' ||
      action === 'skip' ||
      action === 'restart' ||
      action === 'post-transaction-today' ||
      action === 'post-transaction'
    ) {
      hostedAction.mutate({ id, action });
    }
  }
  const isSchedulesLoading = isAstroBudget ? hosted.isPending : local.isLoading;
  const schedules = isAstroBudget
    ? (hosted.data?.schedules ?? [])
    : local.schedules;
  const statuses = isAstroBudget
    ? (hosted.data?.statuses ?? new Map())
    : local.statuses;

  return (
    <ErrorBoundary FallbackComponent={FeatureErrorFallback}>
      <Page header={t('Schedules')}>
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            padding: '0 0 15px',
          }}
        >
          <View
            style={{
              flex: 1,
              flexDirection: 'row',
              justifyContent: 'flex-end',
            }}
          >
            <Search
              placeholder={t('Filter schedules…')}
              value={filter}
              onChange={setFilter}
            />
          </View>
        </View>

        {isAstroBudget && hostedAction.isError && (
          <View role="alert">
            <Trans>Could not update schedule</Trans>
          </View>
        )}
        {isAstroBudget && hosted.isError ? (
          <View role="alert">
            <Trans>Could not load schedules</Trans>
          </View>
        ) : (
          <SchedulesTable
            isLoading={isSchedulesLoading}
            schedules={schedules}
            filter={filter}
            statuses={statuses}
            allowCompleted
            {...(isAstroBudget
              ? { onSelect: onEdit, onAction: onHostedAction }
              : { onSelect: onEdit, onAction })}
            style={{ backgroundColor: theme.tableBackground }}
          />
        )}

        <View
          style={{
            flexDirection: 'row',
            justifyContent: 'space-between',
            margin: '20px 0',
            flexShrink: 0,
          }}
        >
          {!isAstroBudget && (
            <View
              style={{ flexDirection: 'row', alignItems: 'center', gap: '1em' }}
            >
              <Button onPress={onDiscover}>
                <Trans>Find schedules</Trans>
              </Button>
              <Button onPress={onChangeUpcomingLength}>
                <Trans>Change upcoming length</Trans>
              </Button>
            </View>
          )}
          <Button variant="primary" onPress={onAdd}>
            <Trans>Add new schedule</Trans>
          </Button>
        </View>
      </Page>
    </ErrorBoundary>
  );
}
