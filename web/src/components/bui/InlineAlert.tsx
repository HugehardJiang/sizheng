import { AlertTriangle, CheckCircle2, Info, X, XCircle } from 'lucide-react';
import { motion } from 'motion/react';
import type { ReactNode } from 'react';
import { EASE_OUT } from '../../lib/motion';
import { cn } from '../../lib/utils';

export type InlineAlertTone = 'info' | 'success' | 'warning' | 'danger';

export interface InlineAlertProps {
  tone?: InlineAlertTone;
  title?: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  onDismiss?: () => void;
  className?: string;
  children?: ReactNode;
}

const TONE_STYLES: Record<
  InlineAlertTone,
  { container: string; iconWrap: string; icon: typeof Info }
> = {
  info: {
    container:
      'border-zinc-200 bg-zinc-50 text-zinc-900 dark:border-zinc-800 dark:bg-zinc-900/70 dark:text-zinc-100',
    iconWrap: 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900',
    icon: Info,
  },
  success: {
    container:
      'border-emerald-200 bg-emerald-50/80 text-zinc-950 dark:border-emerald-900/60 dark:bg-emerald-950/35 dark:text-zinc-50',
    iconWrap: 'bg-emerald-600 text-white dark:bg-emerald-500 dark:text-zinc-950',
    icon: CheckCircle2,
  },
  warning: {
    container:
      'border-orange-200 bg-orange-50/80 text-zinc-950 dark:border-orange-900/60 dark:bg-orange-950/35 dark:text-zinc-50',
    iconWrap: 'bg-orange-500 text-white dark:bg-orange-400 dark:text-zinc-950',
    icon: AlertTriangle,
  },
  danger: {
    container:
      'border-rose-200 bg-rose-50/80 text-zinc-950 dark:border-rose-900/60 dark:bg-rose-950/35 dark:text-zinc-50',
    iconWrap: 'bg-rose-600 text-white dark:bg-rose-500 dark:text-white',
    icon: XCircle,
  },
};

export function InlineAlert({
  tone = 'info',
  title,
  description,
  action,
  onDismiss,
  className,
  children,
}: InlineAlertProps) {
  const style = TONE_STYLES[tone];
  const Icon = style.icon;
  const hasFullWidthBody = Boolean(title && (description || children || action));

  if (hasFullWidthBody) {
    return (
      <motion.div
        animate={{ opacity: 1, y: 0 }}
        initial={{ opacity: 0, y: 4 }}
        transition={{ duration: 0.22, ease: EASE_OUT }}
        role={tone === 'danger' || tone === 'warning' ? 'alert' : 'status'}
        className={cn(
          'relative rounded-xl border p-3 sm:rounded-2xl sm:p-4',
          style.container,
          className,
        )}
      >
        <div className="flex items-start gap-2 sm:gap-2.5">
          <span
            aria-hidden="true"
            className={cn(
              'flex size-6 shrink-0 items-center justify-center rounded-full sm:size-7',
              style.iconWrap,
            )}
          >
            <Icon className="size-3.5 sm:size-4" />
          </span>

          <div className="min-w-0 flex-1 pt-0.5 text-sm font-semibold leading-5">{title}</div>

          {onDismiss && (
            <button
              type="button"
              onClick={onDismiss}
              aria-label="关闭提示"
              className="-mt-1 -mr-1 flex size-7 shrink-0 items-center justify-center rounded-full text-zinc-500 transition-colors duration-150 hover:bg-black/5 hover:text-zinc-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-400 dark:text-zinc-400 dark:hover:bg-white/10 dark:hover:text-zinc-100"
            >
              <X aria-hidden="true" className="size-4" />
            </button>
          )}
        </div>

        {description && (
          <div className="mt-1.5 text-[13px] leading-relaxed text-zinc-600 dark:text-zinc-400">
            {description}
          </div>
        )}
        {children}
        {action && <div className="mt-2.5 flex flex-wrap items-center gap-1.5 sm:mt-3 sm:gap-2">{action}</div>}
      </motion.div>
    );
  }

  return (
    <motion.div
      animate={{ opacity: 1, y: 0 }}
      initial={{ opacity: 0, y: 4 }}
      transition={{ duration: 0.22, ease: EASE_OUT }}
      role={tone === 'danger' || tone === 'warning' ? 'alert' : 'status'}
      className={cn(
        'relative flex items-start gap-2.5 rounded-xl border p-3 sm:rounded-2xl sm:p-4',
        style.container,
        className,
      )}
    >
      <span
        aria-hidden="true"
        className={cn(
          'flex size-6 shrink-0 items-center justify-center rounded-full sm:size-7',
          style.iconWrap,
        )}
      >
        <Icon className="size-3.5 sm:size-4" />
      </span>

      <div className="min-w-0 flex-1 pt-0.5">
        {title && <div className="text-sm font-semibold leading-5">{title}</div>}
        {description && (
          <div className="text-[13px] leading-relaxed text-zinc-600 dark:text-zinc-400">
            {description}
          </div>
        )}
        {children}
        {action && <div className="mt-2.5 flex flex-wrap items-center gap-2">{action}</div>}
      </div>

      {onDismiss && (
        <button
          type="button"
          onClick={onDismiss}
          aria-label="关闭提示"
          className="-mt-1 -mr-1 flex size-7 shrink-0 items-center justify-center rounded-full text-zinc-500 transition-colors duration-150 hover:bg-black/5 hover:text-zinc-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-400 dark:text-zinc-400 dark:hover:bg-white/10 dark:hover:text-zinc-100"
        >
          <X aria-hidden="true" className="size-4" />
        </button>
      )}
    </motion.div>
  );
}
