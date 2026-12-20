import React from 'react';
import { ProgressRing } from './bui';

interface CircularProgressProps {
  size?: number;
  strokeWidth?: number;
  percent: number;
  colorClass?: string;
  trackClass?: string;
  children?: React.ReactNode;
}

export const CircularProgress: React.FC<CircularProgressProps> = ({
  size = 52,
  strokeWidth = 4,
  percent,
  colorClass = 'stroke-zinc-900 dark:stroke-zinc-100',
  trackClass = 'stroke-zinc-200 dark:stroke-zinc-800',
  children,
}) => (
  <ProgressRing
    size={size}
    strokeWidth={strokeWidth}
    percent={percent}
    indicatorClassName={colorClass}
    trackClassName={trackClass}
  >
    {children}
  </ProgressRing>
);
