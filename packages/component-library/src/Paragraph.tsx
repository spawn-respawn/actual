import type { HTMLProps } from 'react';

import type { CSSProperties } from './styles';

type ParagraphProps = Omit<HTMLProps<HTMLDivElement>, 'style'> & {
  style?: CSSProperties;
  isLast?: boolean;
};

export function Paragraph({
  style,
  isLast,
  children,
  ...props
}: ParagraphProps) {
  return (
    <div
      {...props}
      style={{
        ...(!isLast && { marginBottom: 15 }),
        ...style,
        lineHeight: '1.5em',
      }}
    >
      {children}
    </div>
  );
}
