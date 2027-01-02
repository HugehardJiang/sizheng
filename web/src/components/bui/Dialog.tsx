import { X } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { type ReactNode, useEffect, useId, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useFocusTrap } from '../../hooks/useFocusTrap';
import { EASE_OUT } from '../../lib/motion';
import { cn } from '../../lib/utils';

export interface DialogProps {
  open: boolean;
  onClose: () => void;
  title?: ReactNode;
  description?: ReactNode;
  headerExtra?: ReactNode;
  footer?: ReactNode;
  children: ReactNode;
  size?: 'sm' | 'md' | 'lg' | 'xl';
  className?: string;
  showCloseButton?: boolean;
  align?: 'center' | 'top';
  closeOnBackdropClick?: boolean;
}

const SIZE_CLASS: Record<NonNullable<DialogProps['size']>, string> = {
  sm: 'max-w-md',
  md: 'max-w-lg',
  lg: 'max-w-2xl',
  xl: 'max-w-3xl',
};

export function Dialog({
  open,
  onClose,
  title,
  description,
  headerExtra,
  footer,
  children,
  size = 'lg',
  className,
  showCloseButton = true,
  align = 'center',
  closeOnBackdropClick = true,
}: DialogProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  const backdropRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const descId = useId();

  useFocusTrap(open, panelRef, onClose);

  useEffect(() => {
    if (!open || typeof window === 'undefined') return;
    const vv = window.visualViewport;
    const syncViewport = () => {
      const el = backdropRef.current;
      if (!el) return;
      if (vv && vv.scale <= 1.01) {
        el.style.setProperty('--vv-top', `${Math.max(0, Math.round(vv.offsetTop))}px`);
        el.style.setProperty('--vv-height', `${Math.round(vv.height)}px`);
      } else {
        el.style.removeProperty('--vv-top');
        el.style.removeProperty('--vv-height');
      }
    };

    syncViewport();
    vv?.addEventListener('resize', syncViewport);
    vv?.addEventListener('scroll', syncViewport);
    window.addEventListener('resize', syncViewport);
    return () => {
      vv?.removeEventListener('resize', syncViewport);
      vv?.removeEventListener('scroll', syncViewport);
      window.removeEventListener('resize', syncViewport);
    };
  }, [open]);

  const content = (
    <AnimatePresence>
      {open && (
        <motion.div
          ref={backdropRef}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          initial={{ opacity: 0 }}
          transition={{ duration: 0.16, ease: EASE_OUT }}
          style={{ top: 'var(--vv-top, 0px)', height: 'var(--vv-height, 100dvh)' }}
          className={cn(
            'fixed inset-x-0 z-50 flex justify-center bg-black/50 px-2 backdrop-blur-[2px] sm:px-4',
            align === 'top'
              ? 'items-start pt-2.5 pb-2.5 sm:pt-14 sm:pb-6'
              : 'items-center py-2.5 sm:py-6',
          )}
          onClick={closeOnBackdropClick ? onClose : undefined}
        >
          <motion.div
            ref={panelRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby={title ? titleId : undefined}
            aria-describedby={description ? descId : undefined}
            tabIndex={-1}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 8, scale: 0.985 }}
            initial={{ opacity: 0, y: 8, scale: 0.985 }}
            transition={{ duration: 0.22, ease: EASE_OUT }}
            onClick={(e) => e.stopPropagation()}
            className={cn(
              'flex max-h-full w-full flex-col overflow-hidden rounded-2xl border border-zinc-200 bg-white text-zinc-950 shadow-2xl outline-none sm:max-h-[86dvh] dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-50',
              SIZE_CLASS[size],
              className,
            )}
          >
            {(title || headerExtra || showCloseButton) && (
              <div className="flex shrink-0 items-start justify-between gap-3 border-b border-zinc-200 px-3.5 py-2.5 sm:px-5 sm:py-3.5 dark:border-zinc-800">
                <div className="min-w-0 flex-1">
                  {title && (
                    <h2
                      id={titleId}
                      className="text-base font-semibold tracking-tight text-zinc-950 dark:text-zinc-50"
                    >
                      {title}
                    </h2>
                  )}
                  {description && (
                    <p id={descId} className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
                      {description}
                    </p>
                  )}
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  {headerExtra}
                  {showCloseButton && (
                    <button
                      type="button"
                      onClick={onClose}
                      aria-label="关闭弹窗"
                      className="flex size-8 items-center justify-center rounded-full text-zinc-500 transition-colors duration-150 ease-out hover:bg-zinc-100 hover:text-zinc-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-400 dark:text-zinc-400 dark:hover:bg-zinc-900 dark:hover:text-zinc-50"
                    >
                      <X aria-hidden="true" className="size-4" />
                    </button>
                  )}
                </div>
              </div>
            )}

            <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">{children}</div>

            {footer && (
              <div className="shrink-0 border-t border-zinc-200 px-3.5 py-2.5 sm:px-5 sm:py-3 dark:border-zinc-800">
                {footer}
              </div>
            )}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );

  if (typeof document === 'undefined') return null;
  return createPortal(content, document.body);
}
