import React from 'react';

import { theme } from '@actual-app/components/theme';
import { View } from '@actual-app/components/view';

import { useReducedMotion } from '#hooks/useReducedMotion';

export function CalendarCardSkeleton() {
  const reducedMotion = useReducedMotion();
  const cell = `tw:rounded-[4px] tw:bg-calendar-cell ${reducedMotion ? 'tw:opacity-70' : 'tw:animate-report-calendar-pulse'}`;
  return (
    <View style={{ flex: 1, gap: 4 }} aria-hidden="true">
      <View
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(7, 1fr)',
          gap: 2,
        }}
      >
        {Array.from({ length: 7 }, (_, i) => (
          <View key={i} style={{ alignItems: 'center', padding: '3px 0' }}>
            <div
              className={cell}
              style={{
                width: 14,
                height: 10,
                backgroundColor: theme.pageTextSubdued,
              }}
            />
          </View>
        ))}
      </View>
      <View
        style={{
          flex: 1,
          display: 'grid',
          gridTemplateColumns: 'repeat(7, 1fr)',
          gridTemplateRows: 'repeat(6, 1fr)',
          gap: 2,
        }}
      >
        {Array.from({ length: 42 }, (_, i) => (
          <div
            key={i}
            className={cell}
            // stagger the pulse diagonally
            style={{
              animationDelay: `${((i % 7) + Math.floor(i / 7)) * 0.04}s`,
            }}
          />
        ))}
      </View>
    </View>
  );
}
