import React from 'react';
import type { CSSProperties } from 'react';

import { Button } from '@actual-app/components/button';
import { theme } from '@actual-app/components/theme';

import { friendlyOp } from '#util/rule';

type OpButtonProps = {
  op: string;
  isSelected: boolean;
  onPress: () => void;
  style?: CSSProperties;
};

export function OpButton({ op, isSelected, style, onPress }: OpButtonProps) {
  return (
    <Button
      variant="bare"
      className={isSelected ? 'tw:operator-selected' : undefined}
      style={({ isHovered, isPressed }) => ({
        ...(!isSelected &&
          !isHovered &&
          !isPressed && { backgroundColor: theme.pillBackground }),
        ...style,
      })}
      onPress={onPress}
    >
      {friendlyOp(op)}
    </Button>
  );
}
