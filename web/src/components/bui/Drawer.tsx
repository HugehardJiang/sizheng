import { X } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { type ReactNode, useId, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useFocusTrap } from '../../hooks/useFocusTrap';
import { EASE_OUT } from '../../lib/motion';
import { cn } from '../../lib/utils';

export interface DrawerProps {
  open: boolean;
  onClose: () => void;
  side?: 'bottom' | 'left' | 'right';
  title?: ReactNode;
  description?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  className?: string;
  panelDataTour?: string;
}

export function Drawer({
  open,
  onClose,
  side = 'bottom',
  title,
  description,
  children,
  footer,
  className,
  panelDataTour,
}: DrawerProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const descId = useId();

  useFocusTrap(open, panelRef, onClose);

  const slideVariants = {
    bottom: {
      initial: { y: '100%' },
      animate: { y: 0 },
      exit: { y: '100%' },
      container: 'items-end justify-center',
      panel: 'max-h-[85vh] w-full max-w-xl rounded-t-2xl border-t border-x border-b-0',
    },
    left: {
      initial: { x: '-100%' },
      animate: { x: 0 },
      exit: { x: '-100%' },
      container: 'items-stretch justify-start',
      panel: 'h-full w-80 max-w-[85vw] rounded-r-2xl border-r',
    },
    right: {
      initial: { x: '100%' },
      animate: { x: 0 },
      exit: { x: '100%' },
      container: 'items-stretch justify-end',
      panel: 'h-full w-80 max-w-[85vw] rounded-l-2xl border-l',
    },
  }[side];

  const content = (
    <AnimatePresence>
      {open && (
        <motion.div
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          initial={{ opacity: 0 }}
          transition={{ duration: 0.18, ease: EASE_OUT }}
          className={cn(
            'fixed inset-0 z-50 flex bg-black/50 backdrop-blur-[2px]',
            slideVariants.container,
          )}
          onClick={onClose}
        >
          <motion.div
            ref={panelRef}
            data-tour={panelDataTour}
            role="dialog"
            aria-modal="true"
            aria-labelledby={title ? titleId : undefined}
            aria-describedby={description ? descId : undefined}
            tabIndex={-1}
            animate={slideVariants.animate}
            exit={slideVariants.exit}
            initial={slideVariants.initial}
            transition={{ duration: 0.28, ease: EASE_OUT }}
            onClick={(e) => e.stopPropagation()}
            className={cn(
              'flex flex-col overflow-hidden border-zinc-200 bg-white text-zinc-950 shadow-2xl outline-none dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-50',
              slideVariants.panel,
              className,
            )}
          >
            {side === 'bottom' && (
              <div aria-hidden="true" className="flex h-5 shrink-0 items-center justify-center">
                <span className="h-1 w-9 rounded-full bg-zinc-300 dark:bg-zinc-700" />
              </div>
            )}

            {(title || description) && (
              <div className="flex shrink-0 items-start justify-between gap-3 border-b border-zinc-200 px-5 py-3.5 dark:border-zinc-800">
                <div className="min-w-0 flex-1">
                  {title && (
                    <h2
                      id={titleId}
                      className="text-sm font-semibold tracking-tight text-zinc-950 dark:text-zinc-50"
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
                <button
                  type="button"
                  onClick={onClose}
                  aria-label="关闭抽屉"
                  className="flex size-7 shrink-0 items-center justify-center rounded-full text-zinc-500 transition-colors duration-150 hover:bg-zinc-100 hover:text-zinc-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-400 dark:text-zinc-400 dark:hover:bg-zinc-900 dark:hover:text-zinc-50"
                >
                  <X aria-hidden="true" className="size-4" />
                </button>
              </div>
            )}

            <div className="min-h-0 flex-1 overflow-y-auto">{children}</div>

            {footer && (
              <div className="shrink-0 border-t border-zinc-200 px-5 py-3.5 dark:border-zinc-800">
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
