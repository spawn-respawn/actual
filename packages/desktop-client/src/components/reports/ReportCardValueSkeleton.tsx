import React from 'react';

import { View } from '@actual-app/components/view';

import { useReducedMotion } from '#hooks/useReducedMotion';

export function ReportCardValueSkeleton() {
  const reducedMotion = useReducedMotion();
  return (
    <View
      style={{
        flex: 1,
        justifyContent: 'center',
        alignItems: 'center',
        width: '100%',
      }}
    >
      <div
        aria-hidden="true"
        className={`tw:h-[32px] tw:w-[55%] tw:max-w-[160px] tw:rounded-[6px] tw:bg-report-skeleton ${reducedMotion ? 'tw:opacity-25' : 'tw:animate-report-value-pulse'}`}
      />
    </View>
  );
}
