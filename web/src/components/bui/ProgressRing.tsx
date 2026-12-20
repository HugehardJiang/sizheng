import * as React from 'react';
import { cn } from '../../lib/utils';

export interface ProgressRingProps {
  percent: number;
  size?: number;
  strokeWidth?: number;
  tone?: 'default' | 'success' | 'danger' | 'warning';
  indicatorClassName?: string;
  trackClassName?: string;
  className?: string;
  children?: React.ReactNode;
}

const TONE_STROKE: Record<NonNullable<ProgressRingProps['tone']>, string> = {
  default: 'stroke-zinc-900 dark:stroke-zinc-100',
  success: 'stroke-emerald-600 dark:stroke-emerald-400',
  danger: 'stroke-rose-600 dark:stroke-rose-400',
  warning: 'stroke-orange-500 dark:stroke-orange-400',
};

export function ProgressRing({
  percent,
  size = 52,
  strokeWidth = 4,
  tone = 'default',
  indicatorClassName,
  trackClassName = 'stroke-zinc-200 dark:stroke-zinc-800',
  className,
  children,
}: ProgressRingProps) {
  const clamped = Math.max(0, Math.min(100, percent));
  const radius = (size - strokeWidth) / 2;
  const circumference = 2 * Math.PI * radius;
  const offset = circumference - (clamped / 100) * circumference;

  return (
    <div
      className={cn(
        'relative inline-flex shrink-0 items-center justify-center tabular-nums',
        className,
      )}
      style={{ width: size, height: size }}
    >
      <svg aria-hidden="true" width={size} height={size} className="-rotate-90">
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          strokeWidth={strokeWidth}
          className={trackClassName}
        />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          strokeWidth={strokeWidth}
          strokeDasharray={circumference}
          strokeDashoffset={offset}
          strokeLinecap="round"
          className={cn(
            TONE_STROKE[tone],
            'transition-[stroke-dashoffset] duration-500 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none',
            indicatorClassName,
          )}
        />
      </svg>
      {children && (
        <div className="absolute inset-0 flex items-center justify-center">{children}</div>
      )}
    </div>
  );
}
