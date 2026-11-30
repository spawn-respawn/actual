import React from 'react';
import type { ComponentProps, CSSProperties, ReactNode } from 'react';

import { Button } from '@actual-app/components/button';

import { Link } from '#components/common/Link';

type ItemContentProps = {
  style: CSSProperties;
  to: string;
  onClick: ComponentProps<typeof Button>['onPress'];
  activeStyle: CSSProperties;
  children: ReactNode;
  forceActive?: boolean;
};

export function ItemContent({
  style,
  to,
  onClick,
  activeStyle,
  forceActive,
  children,
}: ItemContentProps) {
  return onClick ? (
    <Button
      variant="bare"
      style={{
        justifyContent: 'flex-start',
        ...style,
        ...(forceActive ? activeStyle : {}),
      }}
      onPress={onClick}
    >
      {children}
    </Button>
  ) : (
    <Link
      variant="internal"
      to={to}
      style={style}
      activeStyle={activeStyle}
      className="tw:[&:hover]:bg-[var(--color-sidebarItemBackgroundHover)]"
    >
      {children}
    </Link>
  );
}
