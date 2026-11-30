import type { ReactNode } from 'react';

import { Button } from '#Button';
import type { CSSProperties } from '#styles';
import { theme } from '#theme';

type ModeButtonProps = {
  selected: boolean;
  children: ReactNode;
  style?: CSSProperties;
  onSelect: () => void;
};

export function ModeButton({
  selected,
  children,
  style,
  onSelect,
}: ModeButtonProps) {
  return (
    <Button
      variant="bare"
      style={({ isHovered, isPressed }) => ({
        padding: '5px 10px',
        ...(!isHovered &&
          !isPressed && { backgroundColor: theme.menuBackground }),
        fontSize: 'inherit',
        ...style,
        ...(selected && {
          backgroundColor: isHovered
            ? theme.buttonPrimaryBackgroundHover
            : theme.buttonPrimaryBackground,
          color: isHovered
            ? theme.buttonPrimaryTextHover
            : theme.buttonPrimaryText,
        }),
      })}
      onPress={onSelect}
    >
      {children}
    </Button>
  );
}
