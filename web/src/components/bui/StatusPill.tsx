import type { ReactNode } from 'react';
import { cn } from '../../lib/utils';

export type StatusPillTone = 'neutral' | 'success' | 'danger' | 'warning' | 'inverted';

export interface StatusPillProps {
  tone?: StatusPillTone;
  dot?: boolean;
  pulse?: boolean;
  icon?: ReactNode;
  children: ReactNode;
  className?: string;
}

const TONE_CLASS: Record<StatusPillTone, string> = {
  neutral:
    'border-zinc-200 bg-zinc-50 text-zinc-700 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300',
  success:
    'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-500/25 dark:bg-emerald-500/10 dark:text-emerald-300',
  danger:
    'border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-500/25 dark:bg-rose-500/10 dark:text-rose-300',
  warning:
    'border-orange-200 bg-orange-50 text-orange-700 dark:border-orange-500/25 dark:bg-orange-500/10 dark:text-orange-300',
  inverted:
    'border-zinc-900 bg-zinc-950 text-zinc-50 dark:border-zinc-200 dark:bg-zinc-50 dark:text-zinc-950',
};

const DOT_CLASS: Record<StatusPillTone, string> = {
  neutral: 'bg-zinc-500 dark:bg-zinc-400',
  success: 'bg-emerald-500 dark:bg-emerald-400',
  danger: 'bg-rose-500 dark:bg-rose-400',
  warning: 'bg-orange-500 dark:bg-orange-400',
  inverted: 'bg-emerald-400 dark:bg-emerald-600',
};

export function StatusPill({
  tone = 'neutral',
  dot = false,
  pulse = false,
  icon,
  children,
  className,
}: StatusPillProps) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium tabular-nums',
        TONE_CLASS[tone],
        className,
      )}
    >
      {dot && (
        <span
          aria-hidden="true"
          className={cn(
            'size-1.5 shrink-0 rounded-full',
            DOT_CLASS[tone],
            pulse && 'animate-pulse',
          )}
        />
      )}
      {icon}
      <span>{children}</span>
    </span>
  );
}
