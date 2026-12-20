import { Inbox, type LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from '../../lib/utils';

export interface EmptyStateProps {
  icon?: LucideIcon;
  title: string;
  description?: string;
  action?: ReactNode;
  className?: string;
}

export function EmptyState({
  icon: Icon = Inbox,
  title,
  description,
  action,
  className,
}: EmptyStateProps) {
  return (
    <div
      className={cn(
        'bui-enter flex flex-col items-center justify-center rounded-2xl border border-zinc-200 bg-white px-6 py-12 text-center dark:border-zinc-800 dark:bg-zinc-950',
        className,
      )}
    >
      {/* Fanned architectural cards motif matching BUI EmptyState */}
      <div aria-hidden="true" className="relative mb-5 h-16 w-28">
        <div className="absolute inset-x-4 top-1.5 h-12 -rotate-6 -translate-x-3 rounded-xl border border-zinc-200 bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-900" />
        <div className="absolute inset-x-4 top-1.5 h-12 rotate-6 translate-x-3 rounded-xl border border-zinc-200 bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-900" />
        <div className="relative mx-auto flex size-12 items-center justify-center rounded-xl border border-zinc-300 border-dashed bg-white text-zinc-700 shadow-xs dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-200">
          <Icon className="size-5" />
        </div>
      </div>

      <h3 className="text-[15px] font-semibold tracking-tight text-zinc-950 dark:text-zinc-50">
        {title}
      </h3>
      {description && (
        <p className="mt-1 max-w-sm text-xs leading-relaxed text-zinc-500 dark:text-zinc-400">
          {description}
        </p>
      )}
      {action && (
        <div className="mt-4 flex flex-wrap items-center justify-center gap-2">{action}</div>
      )}
    </div>
  );
}
