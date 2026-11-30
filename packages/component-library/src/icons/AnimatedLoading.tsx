import React from 'react';
import type { SVGProps } from 'react';

import '../animations.css';

import { SvgLoading } from './Loading';

export function AnimatedLoading(props: SVGProps<SVGSVGElement>) {
  return (
    <span className="actual-loading-spinner">
      <SvgLoading {...props} />
    </span>
  );
}
